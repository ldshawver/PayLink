/**
 * Voiding an expense payment so a new check can be cut.
 * Real server + DISPOSABLE database. Synthetic data only, no email.
 *
 * Covers POST /api/expenses/:id/reverse-paid (undo "Mark Paid" when no ledger
 * payment exists) and POST /api/expense-payments/:id/void (ledger payment):
 * reason required, CSRF, other tenant refused, payment kept as void, expense
 * back to unpaid, audit rows written, and Cut Check eligible again.
 *
 *   TEST_DATABASE_URL=<disposable db> npx tsx tests/expense-void-payment-db.test.ts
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
    const t = this.jar.get("csrf_token");
    if (opts.csrf !== false && method !== "GET" && t) headers["x-csrf-token"] = decodeURIComponent(t);
    const res = await fetch(`${this.base}${p}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: "manual" });
    this.absorb(res);
    const text = await res.text(); let json: any; try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: res.status, body: json };
  }
}

async function main() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) { console.log("TEST_DATABASE_URL not set — skipping expense void-payment DB tests (0 run)."); return; }
  for (const p of FORBIDDEN) if (p.test(url)) throw new Error("TEST_DATABASE_URL looks like staging/production. Refusing.");
  if (process.env.DATABASE_URL && process.env.DATABASE_URL === url) throw new Error("TEST_DATABASE_URL equals DATABASE_URL. Refusing.");
  const pool = new Pool({ connectionString: url, max: 4 });
  const dbName = (await pool.query("SELECT current_database() n")).rows[0].n as string;
  if (FORBIDDEN.some((p) => p.test(dbName))) throw new Error("protected database name");
  for (const k of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "OPENAI_API_KEY", "XAI_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS", "SENDGRID_API_KEY", "RESEND_API_KEY"]) delete process.env[k];

  const sfx = crypto.randomBytes(3).toString("hex");
  const workerIds: string[] = [];
  const companyIds: string[] = [], userIds: string[] = [], tenantIds: string[] = [], expenseIds: string[] = [];
  const pw = `Pw-${sfx}-void`; const pwHash = await bcrypt.hash(pw, 10);
  const co: Record<string, string> = {}, U: Record<string, string> = {}, UID: Record<string, string> = {};
  let server: Awaited<ReturnType<typeof startTestServer>> | undefined;
  const mkCompany = async (key: string) => {
    const c = crypto.randomUUID(); co[key] = c; companyIds.push(c);
    await pool.query(`INSERT INTO companies (id, name, subscription_status) VALUES ($1,$2,'active')`, [c, `ZZ VOID ${key} ${sfx}`]);
    const t = (await pool.query(`INSERT INTO tenants (name, slug, status) VALUES ($1,$1,'active') RETURNING id`, [`zz-void-${key.toLowerCase()}-${sfx}`])).rows[0].id;
    tenantIds.push(t);
    await pool.query(`INSERT INTO tenant_companies (tenant_id, company_id, is_primary) VALUES ($1,$2,true)`, [t, c]);
  };
  const mkUser = async (key: string, role: string, company: string) => {
    const u = crypto.randomUUID(); U[key] = `zz_void_${key}_${sfx}`; UID[key] = u; userIds.push(u);
    await pool.query(`INSERT INTO users (id, username, password, role, company_id, is_active) VALUES ($1,$2,$3,$4,$5,true)`, [u, U[key], pwHash, role, company]);
  };
  const submitter: Record<string, string> = {};
  const mkExpense = async (company: string, paid: boolean, checkNumber: string | null) => {
    if (!submitter[company]) {
      const w = crypto.randomUUID(); submitter[company] = w; workerIds.push(w);
      await pool.query(`INSERT INTO workers (id, company_id, first_name, last_name, worker_type, status) VALUES ($1,$2,'ZZ',$3,'employee','active')`, [w, company, `Void${sfx}`]);
    }
    const id = crypto.randomUUID(); expenseIds.push(id);
    await pool.query(`INSERT INTO expenses (id, company_id, submitter_id, expense_date, description, amount, vendor, status, payment_status, check_number, paid_at)
      VALUES ($1,$2,$3,NOW(),'ZZ void test','125.00','ZZ Vendor','approved',$4,$5,$6)`, [id, company, submitter[company], paid ? "paid" : "unpaid", checkNumber, paid ? new Date() : null]);
    return id;
  };
  const login = async (key: string) => {
    const d = new Device(server!.baseUrl);
    const r = await d.req("POST", "/api/auth/login", { username: U[key], password: pw });
    if (r.status !== 200) throw new Error(`login ${key} ${r.status}`);
    await d.req("GET", "/api/auth/me"); return d;
  };
  const exp = async (id: string) => (await pool.query(`SELECT payment_status, check_number, paid_at FROM expenses WHERE id = $1`, [id])).rows[0];

  try {
    await mkCompany("A"); await mkCompany("B");
    await mkUser("adminA", "admin", co.A); await mkUser("adminB", "admin", co.B); await mkUser("empA", "employee", co.A);
    server = await startTestServer(url);
    const adminA = await login("adminA"), adminB = await login("adminB"), empA = await login("empA");

    console.log("\n— Mark Paid with no payment record → Undo Paid —");
    const e1 = await mkExpense(co.A, true, "0101");
    let r = await adminA.req("POST", `/api/expenses/${e1}/reverse-paid`, { reason: "check not cut" }, { csrf: false });
    check("no CSRF → 403", r.status === 403, r.status);
    r = await adminA.req("POST", `/api/expenses/${e1}/reverse-paid`, { reason: "  " });
    check("reason required → 400", r.status === 400, r.body);
    r = await empA.req("POST", `/api/expenses/${e1}/reverse-paid`, { reason: "x" });
    check("employee → 403", r.status === 403, r.status);
    r = await adminB.req("POST", `/api/expenses/${e1}/reverse-paid`, { reason: "x" });
    check("admin of another tenant → 403", r.status === 403, r.status);
    check("still paid after refusals", (await exp(e1)).payment_status === "paid");
    r = await adminA.req("POST", `/api/expenses/${e1}/reverse-paid`, { reason: "Check not cut, payee info wrong" });
    const after1 = await exp(e1);
    check("admin undoes paid → 200, expense unpaid, check number and paid date cleared",
      r.status === 200 && after1.payment_status === "unpaid" && after1.check_number === null && after1.paid_at === null, { status: r.status, after1 });
    const a1 = (await pool.query(`SELECT action_type, previous_status, new_status, notes, metadata_json FROM expense_approval_actions WHERE object_id = $1`, [e1])).rows;
    check("audit row keeps the previous check number and reason",
      a1.length === 1 && a1[0].action_type === "payment_reversed" && a1[0].previous_status === "paid" && a1[0].new_status === "unpaid"
      && a1[0].notes === "Check not cut, payee info wrong" && JSON.parse(a1[0].metadata_json).previousCheckNumber === "0101", a1);
    r = await adminA.req("POST", `/api/expenses/${e1}/reverse-paid`, { reason: "again" });
    check("second undo → 409 not paid", r.status === 409, r.body);
    r = await adminA.req("POST", `/api/expenses/${e1}/mark-paid`, {});
    check("expense can be paid again afterwards", r.status === 200, r.status);

    console.log("\n— Cut Check / recorded payment → Void —");
    const e2 = await mkExpense(co.A, true, "0102");
    const pid = (await pool.query(`INSERT INTO expense_payments (company_id, expense_id, amount, payment_method, status, reference_number)
      VALUES ($1,$2,'125.00','check','completed','0102') RETURNING id`, [co.A, e2])).rows[0].id;
    r = await adminA.req("POST", `/api/expenses/${e2}/reverse-paid`, { reason: "x" });
    check("undo is refused while a payment record exists → 409 HAS_PAYMENT", r.status === 409 && r.body?.error === "HAS_PAYMENT", r.body);
    r = await adminB.req("POST", `/api/expense-payments/${pid}/void`, { reason: "x" });
    check("void by another tenant's admin → 403", r.status === 403, r.status);
    r = await adminA.req("POST", `/api/expense-payments/${pid}/void`, { reason: "Check not cut" });
    const p2 = (await pool.query(`SELECT status, void_reason FROM expense_payments WHERE id = $1`, [pid])).rows[0];
    check("void → payment kept as void with reason, expense unpaid",
      r.status === 200 && p2.status === "void" && p2.void_reason === "Check not cut" && (await exp(e2)).payment_status === "unpaid", { status: r.status, p2 });
    r = await adminA.req("GET", `/api/expenses/${e2}/payments`);
    check("payment list still shows the voided payment", r.status === 200 && r.body.length === 1 && r.body[0].status === "void", r.body);
  } finally {
    if (server) await server.stop();
    await pool.query(`DELETE FROM expense_approval_actions WHERE object_id = ANY($1)`, [expenseIds]).catch(() => {});
    await pool.query(`DELETE FROM expense_payments WHERE expense_id = ANY($1)`, [expenseIds]).catch(() => {});
    await pool.query(`DELETE FROM expenses WHERE id = ANY($1)`, [expenseIds]).catch(() => {});
    await pool.query(`DELETE FROM authorization_audit_log WHERE company_id = ANY($1) OR actor_user_id = ANY($2)`, [companyIds, userIds]).catch(() => {});
    if (userIds.length) await cascadeDelete(pool, "users", userIds);
    if (workerIds.length) await cascadeDelete(pool, "workers", workerIds);
    await pool.query(`DELETE FROM tenant_companies WHERE company_id = ANY($1)`, [companyIds]);
    if (companyIds.length) await cascadeDelete(pool, "companies", companyIds);
    if (tenantIds.length) await cascadeDelete(pool, "tenants", tenantIds);
    const residue = [
      ...await verifyZeroResidue(pool, "companies", companyIds), ...await verifyZeroResidue(pool, "users", userIds),
      ...await verifyZeroResidue(pool, "tenants", tenantIds),
    ];
    check("zero fixture residue", residue.length === 0, residue);
    await pool.end();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
