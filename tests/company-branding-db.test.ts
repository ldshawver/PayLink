/**
 * Company logo / icon upload end to end — real server/index.ts, real sessions,
 * real GET /uploads ownership checks, real paystub PDF.
 *
 * Reproduces the reported bugs (preview 404 right after upload; HEIC / oversize
 * images 500 with no message; logo missing from paystubs) and proves tenant
 * isolation of the new per-company branding storage.
 *
 * Synthetic fixtures only; refuses staging/production URLs; removes its rows
 * and files.
 *
 * Run: TEST_DATABASE_URL=postgresql://user:pass@host:port/disposable_db npx tsx tests/company-branding-db.test.ts
 */
import { Pool } from "pg";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcrypt";
import { startTestServer, login, type Session } from "../scripts/cross-tenant-negative-tests/server-harness";

const FORBIDDEN_PATTERNS = [/staging/i, /production/i, /^prod$/i, /apppaylinkstaging/i, /apppaylinkmain/i];
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: string): void {
  if (ok) { console.log(`  ✓  ${name}`); passed++; }
  else { console.error(`  ✗  ${name}${detail ? ` — ${detail}` : ""}`); failed++; }
}

async function main() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) { console.log("TEST_DATABASE_URL not set — skipping company-branding db tests (0 run)."); return; }
  for (const p of FORBIDDEN_PATTERNS) if (p.test(url)) throw new Error("TEST_DATABASE_URL looks like staging/production. Refusing to run.");
  if (process.env.DATABASE_URL && process.env.DATABASE_URL === url) throw new Error("TEST_DATABASE_URL is identical to DATABASE_URL. Refusing.");

  const pool = new Pool({ connectionString: url, max: 4 });
  const sfx = crypto.randomBytes(4).toString("hex");
  const coA = crypto.randomUUID(), coB = crypto.randomUUID();
  const userIds: string[] = [];
  const wA = crypto.randomUUID(), runA = crypto.randomUUID(), itemA = crypto.randomUUID();
  let server: Awaited<ReturnType<typeof startTestServer>> | undefined;
  try {
    server = await startTestServer(url);
    const base = server.baseUrl;
    await pool.query(`INSERT INTO companies (id, name) VALUES ($1,$2),($3,$4)`, [coA, `CB Co A ${sfx}`, coB, `CB Co B ${sfx}`]);
    await pool.query(`INSERT INTO workers (id, company_id, first_name, last_name, worker_type, pay_rate) VALUES ($1,$2,'Ella','Employee','employee',20)`, [wA, coA]);
    await pool.query(`INSERT INTO payroll_runs (id, company_id, period_start, period_end, pay_date, status) VALUES ($1,$2,'2026-11-01','2026-11-14','2026-11-20','paid')`, [runA, coA]);
    await pool.query(`INSERT INTO payroll_items (id, payroll_run_id, worker_id, gross_pay, deductions, net_pay) VALUES ($1,$2,$3,800,100,700)`, [itemA, runA, wA]);

    const pw = crypto.randomBytes(10).toString("hex");
    const hash = await bcrypt.hash(pw, 10);
    const U: Record<string, string> = {};
    for (const [key, role, co, worker] of [["adminA", "admin", coA, null], ["adminB", "admin", coB, null], ["empA", "employee", coA, wA]] as const) {
      const id = crypto.randomUUID(); userIds.push(id); U[key] = `cb_${key}_${sfx}`;
      await pool.query(`INSERT INTO users (id, username, password, role, company_id, worker_id, is_active) VALUES ($1,$2,$3,$4,$5,$6,true)`, [id, U[key], hash, role, co, worker]);
    }
    const S: Record<string, Session & { csrf: string }> = {};
    for (const k of Object.keys(U)) {
      const s = await login(base, U[k], pw);
      const me = await fetch(`${base}/api/auth/me`, { headers: { cookie: s.cookie } });
      S[k] = { ...s, csrf: (me.headers.get("set-cookie") || "").match(/csrf_token=([0-9a-f]+)/)?.[1] || "" };
    }
    const hdr = (k: string, extra: Record<string, string> = {}) => ({ cookie: `${S[k].cookie}; csrf_token=${S[k].csrf}`, "x-csrf-token": S[k].csrf, ...extra });
    const upload = async (k: string, co: string, kind: string, bytes: Buffer, name: string, opts: { csrf?: boolean } = {}) => {
      const fd = new FormData(); fd.append("file", new Blob([bytes]), name);
      const headers = opts.csrf === false ? { cookie: S[k].cookie } : hdr(k);
      const r = await fetch(`${base}/api/companies/${co}/branding/${kind}`, { method: "POST", body: fd, headers });
      let body: any; try { body = await r.json(); } catch { body = undefined; }
      return { status: r.status, body };
    };
    const companyRow = async (id: string) => (await pool.query(`SELECT logo_url, icon_url FROM companies WHERE id=$1`, [id])).rows[0];

    console.log("\n— upload saves the logo in one step —");
    const up = await upload("adminA", coA, "logo", PNG, "logo.png");
    check("admin uploads PNG logo → 200", up.status === 200 && typeof up.body?.url === "string", `${up.status} ${JSON.stringify(up.body)}`);
    const logoUrl: string = up.body?.url ?? "";
    check("stored under this company's branding folder", logoUrl.startsWith(`/uploads/company-branding/${coA}/logo-`));
    check("companies.logo_url written in the same request", (await companyRow(coA))?.logo_url === logoUrl);
    let r = await fetch(`${base}${logoUrl}`, { headers: { cookie: S.adminA.cookie } });
    check("settings preview loads immediately (was 404)", r.status === 200);
    r = await fetch(`${base}${logoUrl}`);
    check("logo still loads anonymously (emails, public pay pages)", r.status === 200);
    const list = await (await fetch(`${base}/api/companies`, { headers: { cookie: S.adminA.cookie } })).json() as any[];
    check("GET /api/companies returns the new logo", list.find((c) => c.id === coA)?.logoUrl === logoUrl);
    const iconUp = await upload("adminA", coA, "icon", PNG, "icon.png");
    check("icon uploads to icon_url", iconUp.status === 200 && (await companyRow(coA))?.icon_url === iconUp.body?.url);

    console.log("\n— clear error messages instead of 500 —");
    const heic = await upload("adminA", coA, "logo", Buffer.from("\0\0\0\x18ftypheic\0\0\0\0", "binary"), "IMG_0001.HEIC");
    check("HEIC → 400 with a message", heic.status === 400 && /PNG or JPG/.test(heic.body?.message || ""), `${heic.status}`);
    const svg = await upload("adminA", coA, "logo", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), "logo.png");
    check("SVG renamed .png → 400 (bytes checked, not name)", svg.status === 400);
    const big = await upload("adminA", coA, "logo", Buffer.concat([PNG, Buffer.alloc(6 * 1024 * 1024)]), "big.png");
    check("over 5 MB → 413 with a message", big.status === 413 && /5 MB/.test(big.body?.message || ""), `${big.status}`);
    check("failed uploads left the saved logo alone", (await companyRow(coA))?.logo_url === logoUrl);
    const unknownKind = await upload("adminA", coA, "bank", PNG, "x.png");
    check("unknown kind → 404", unknownKind.status === 404);
    const noCsrf = await upload("adminA", coA, "logo", PNG, "logo.png", { csrf: false });
    check("missing CSRF token → 403", noCsrf.status === 403);

    console.log("\n— tenant isolation —");
    const cross = await upload("adminB", coA, "logo", PNG, "evil.png");
    check("company B admin cannot set company A's logo (404)", cross.status === 404);
    check("company A logo unchanged", (await companyRow(coA))?.logo_url === logoUrl);
    const emp = await upload("empA", coA, "logo", PNG, "x.png");
    check("employee cannot upload a company logo", emp.status === 403, `${emp.status}`);
    const upB = await upload("adminB", coB, "logo", PNG, "b.png");
    check("company B admin uploads its own logo", upB.status === 200 && upB.body?.url.startsWith(`/uploads/company-branding/${coB}/`));
    const patch = async (k: string, co: string, body: unknown) => {
      const rr = await fetch(`${base}/api/companies/${co}`, { method: "PATCH", headers: hdr(k, { "content-type": "application/json" }), body: JSON.stringify(body) });
      return rr.status;
    };
    check("PATCH pointing A's logo at B's file → 400", (await patch("adminA", coA, { logoUrl: upB.body?.url })) === 400);
    check("PATCH pointing A's logo at an arbitrary upload → 400", (await patch("adminA", coA, { logoUrl: "/uploads/some-w9-scan.png" })) === 400);
    check("PATCH echoing the stored logo (Save Changes) → 200", (await patch("adminA", coA, { name: `CB Co A ${sfx}`, logoUrl })) === 200);
    check("logo unchanged after rejected PATCHes", (await companyRow(coA))?.logo_url === logoUrl);

    console.log("\n— paystub PDF carries the logo —");
    r = await fetch(`${base}/api/my/paystubs/${itemA}/pdf`, { headers: { cookie: S.empA.cookie } });
    const pdf = Buffer.from(await r.arrayBuffer()).toString("latin1");
    check("employee downloads paystub → 200 PDF", r.status === 200 && pdf.startsWith("%PDF"), `${r.status}`);
    check("paystub PDF embeds an image (company logo)", /\/Subtype\s*\/Image/.test(pdf));

    console.log("\n— payroll check PDF carries the logo —");
    await pool.query(`INSERT INTO remittance_sources (company_id, name, type, routing_number, account_number, institution, status) VALUES ($1,'CB Bank','check','011000015','123456789','Test Bank','enabled')`, [coA]);
    r = await fetch(`${base}/api/checks/${itemA}/pdf`, { headers: { cookie: S.adminA.cookie } });
    const checkPdf = Buffer.from(await r.arrayBuffer()).toString("latin1");
    check("payroll check PDF → 200", r.status === 200 && checkPdf.startsWith("%PDF"), `${r.status} ${checkPdf.slice(0, 160)}`);
    check("payroll check PDF embeds the company logo (was dropped)", /\/Subtype\s*\/Image/.test(checkPdf));

    console.log("\n— remove —");
    const del = await fetch(`${base}/api/companies/${coA}/branding/logo`, { method: "DELETE", headers: hdr("adminA") });
    check("DELETE clears logo_url", del.status === 200 && (await companyRow(coA))?.logo_url === null);
    const delCross = await fetch(`${base}/api/companies/${coA}/branding/icon`, { method: "DELETE", headers: hdr("adminB") });
    check("company B admin cannot remove company A's icon", delCross.status === 404 && !!(await companyRow(coA))?.icon_url);
    r = await fetch(`${base}/api/my/paystubs/${itemA}/pdf`, { headers: { cookie: S.empA.cookie } });
    check("paystub still renders from the icon when the logo is removed", r.status === 200 && /\/Subtype\s*\/Image/.test(Buffer.from(await r.arrayBuffer()).toString("latin1")));
  } finally {
    await pool.query(`DELETE FROM check_print_audit_logs WHERE company_id = ANY($1::varchar[])`, [[coA, coB]]).catch(() => {});
    await pool.query(`DELETE FROM remittance_sources WHERE company_id = ANY($1::varchar[])`, [[coA, coB]]).catch(() => {});
    await pool.query(`DELETE FROM payroll_items WHERE id=$1`, [itemA]).catch(() => {});
    await pool.query(`DELETE FROM payroll_runs WHERE id=$1`, [runA]).catch(() => {});
    await pool.query(`DELETE FROM authorization_audit_log WHERE company_id = ANY($1::varchar[])`, [[coA, coB]]).catch(() => {});
    await pool.query(`DELETE FROM expense_approval_actions WHERE company_id = ANY($1::varchar[])`, [[coA, coB]]).catch(() => {});
    await pool.query(`DELETE FROM users WHERE id = ANY($1::varchar[])`, [userIds]).catch(() => {});
    await pool.query(`DELETE FROM workers WHERE id=$1`, [wA]).catch(() => {});
    await pool.query(`DELETE FROM companies WHERE id = ANY($1::varchar[])`, [[coA, coB]]).catch(() => {});
    for (const co of [coA, coB]) fs.rmSync(path.join(process.cwd(), "uploads", "company-branding", co), { recursive: true, force: true });
    await server?.stop();
    await pool.end();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
