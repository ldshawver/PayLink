/**
 * Administrator draft-invoice status controls — the complete lifecycle on a
 * real server (in-process harness) and a DISPOSABLE database:
 *   signed contract → draft invoice → administrator edit + finalization →
 *   return to draft → re-finalize → approval → payment → reconciliation
 * plus the invoice generated automatically when a proposal-backed contract is
 * signed, duplicate-invoice and duplicate-payment protection, tenant isolation,
 * actionable validation errors, the audit of every transition, and that Void /
 * Mark as Duplicate still work.
 *
 *   TEST_DATABASE_URL=<disposable db> npx tsx tests/contractor-invoice-admin-lifecycle-db.test.ts
 */
import { Pool } from "pg";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import bcrypt from "bcrypt";
import { startTestServer } from "../scripts/cross-tenant-negative-tests/server-harness";
import { cascadeDelete, verifyZeroResidue } from "../scripts/cross-tenant-negative-tests/cascade-cleanup";
import { autoCreateProposalBackedInvoice } from "../server/contract-signing-flow";

const FORBIDDEN = [/staging/i, /production/i, /^prod$/i, /apppaylinkstaging/i, /apppaylinkmain/i, /paylinkapp/i];
let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { passed++; console.log(`  ✓  ${name}`); }
  else { failed++; console.error(`  ✗  ${name}${detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 600)}` : ""}`); }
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
  private headers(method: string, json: boolean, extra: Record<string, string> = {}) {
    const h: Record<string, string> = { ...extra };
    if (this.jar.size) h.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
    if (json) h["content-type"] = "application/json";
    const t = this.jar.get("csrf_token");
    if (method !== "GET" && t) h["x-csrf-token"] = decodeURIComponent(t);
    return h;
  }
  async req(method: string, p: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(`${this.base}${p}`, { method, headers: this.headers(method, body !== undefined, headers), body: body !== undefined ? JSON.stringify(body) : undefined, redirect: "manual" });
    this.absorb(res);
    const text = await res.text(); let json: any; try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: res.status, body: json, text };
  }
  async upload(p: string, file: Buffer, filename: string, type = "image/jpeg") {
    const fd = new FormData(); fd.append("file", new Blob([file], { type }), filename);
    const res = await fetch(`${this.base}${p}`, { method: "POST", headers: this.headers("POST", false), body: fd, redirect: "manual" });
    this.absorb(res);
    return { status: res.status };
  }
}
const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(1500)]);

async function main() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) { console.log("TEST_DATABASE_URL not set — skipping invoice lifecycle DB tests (0 run)."); return; }
  for (const p of FORBIDDEN) if (p.test(url)) throw new Error("TEST_DATABASE_URL looks like staging/production. Refusing.");
  if (process.env.DATABASE_URL && process.env.DATABASE_URL === url) throw new Error("TEST_DATABASE_URL equals DATABASE_URL. Refusing.");
  const pool = new Pool({ connectionString: url, max: 4 });
  const dbName = (await pool.query("SELECT current_database() n")).rows[0].n as string;
  if (FORBIDDEN.some((p) => p.test(dbName))) throw new Error("protected database name");
  for (const m of ["0042_contractor_onboarding_esign", "0043_private_personnel_documents", "0044_contractor_onboarding_esign_events"]) {
    await pool.query(fs.readFileSync(path.join(process.cwd(), `migrations/${m}.sql`), "utf8").replace(/^\\set .*$/m, ""));
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "inv-private-"));
  const jobDir = fs.mkdtempSync(path.join(os.tmpdir(), "inv-jobs-"));
  for (const k of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "OPENAI_API_KEY", "XAI_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS", "DOCUMENSO_URL", "MYPAYLINK_DOCUMENSO_API_KEY", "STRIPE_SECRET_KEY"]) delete process.env[k];
  Object.assign(process.env, { PRIVATE_DOCUMENT_ENCRYPTION_KEY: crypto.randomBytes(32).toString("base64"), PRIVATE_DOCUMENT_DIR: dir, PRIVATE_STORAGE_DIR: jobDir });

  const sfx = crypto.randomBytes(3).toString("hex");
  const companyIds: string[] = [], userIds: string[] = [], tenantIds: string[] = [];
  const pw = `Pw-${sfx}-inv`; const pwHash = await bcrypt.hash(pw, 10);
  const co: Record<string, string> = {}; const U: Record<string, string> = {}; const UID: Record<string, string> = {};
  let server: Awaited<ReturnType<typeof startTestServer>> | undefined;
  const mkTenant = async (key: string) => (await pool.query(`INSERT INTO tenants (name, slug, status) VALUES ($1,$1,'active') RETURNING id`, [`zz-inv-${key.toLowerCase()}-${sfx}`])).rows[0].id as string;
  const mkCompany = async (key: string, tenant: string) => {
    const c = crypto.randomUUID(); co[key] = c; companyIds.push(c);
    await pool.query(`INSERT INTO companies (id, name, subscription_status) VALUES ($1,$2,'active')`, [c, `ZZ INV ${key} ${sfx}`]);
    await pool.query(`INSERT INTO tenant_companies (tenant_id, company_id, is_primary) VALUES ($1,$2,true)`, [tenant, c]);
  };
  const mkUser = async (key: string, role: string, company: string | null, workerId: string | null = null) => {
    const u = crypto.randomUUID(); U[key] = `zz_inv_${key}_${sfx}`; UID[key] = u; userIds.push(u);
    await pool.query(`INSERT INTO users (id, username, password, role, company_id, worker_id, is_active) VALUES ($1,$2,$3,$4,$5,$6,true)`, [u, U[key], pwHash, role, company, workerId]);
  };
  const login = async (key: string) => {
    const d = new Device(server!.baseUrl);
    const r = await d.req("POST", "/api/auth/login", { username: U[key], password: pw });
    if (r.status !== 200) throw new Error(`login ${key} ${r.status} ${r.text.slice(0, 200)}`);
    await d.req("GET", "/api/auth/me"); return d;
  };
  const inv = async (id: string) => (await pool.query(`SELECT * FROM contractor_invoices WHERE id=$1`, [id])).rows[0];
  const actions = async (id: string) => (await pool.query(`SELECT action_type, actor_user_id, previous_status, new_status, notes, metadata_json, created_at FROM expense_approval_actions WHERE object_type='contractor_invoice' AND object_id=$1 ORDER BY created_at, id`, [id])).rows;
  const seedSigned = async (c: { workerId: string; onboardingId: string }, company: string, stepKey: string, docType: string, kind: string) => {
    const step = (await pool.query(`SELECT id FROM onboarding_steps WHERE onboarding_id=$1 AND step_key=$2`, [c.onboardingId, stepKey])).rows[0].id;
    const docId = crypto.randomUUID();
    await pool.query(`INSERT INTO private_personnel_documents (id, company_id, worker_id, onboarding_id, document_kind, mime_type, byte_size, ciphertext_sha256, enc_key_id, enc_iv, enc_tag, uploaded_by_user_id)
                      VALUES ($1,$2,$3,$4,$5,'application/pdf',100,'x','x','x','x','system:documenso')`, [docId, company, c.workerId, c.onboardingId, kind]);
    await pool.query(`INSERT INTO documenso_signature_requests (document_type, related_record_id, company_id, status, documenso_document_id, completed_pdf_file_id, completed_at)
                      VALUES ($1,$2,$3,'completed',$4,$5,now())`, [docType, step, company, `env_${docId.slice(0, 8)}`, docId]);
    await pool.query(`UPDATE onboarding_steps SET status='completed', completed_at=now() WHERE id=$1`, [step]);
  };

  try {
    const tA = await mkTenant("A"), tB = await mkTenant("B"); tenantIds.push(tA, tB);
    await mkCompany("A", tA); await mkCompany("B", tB);
    await mkUser("adminA", "admin", co.A); await mkUser("adminB", "admin", co.B);
    server = await startTestServer(url);
    const adminA = await login("adminA"), adminB = await login("adminB");

    // A verified contractor (the marketplace gate applies to invoice actions).
    let r = await adminA.req("POST", "/api/contractor-onboarding", { firstName: "Ivy", lastName: `Invoice${sfx}`, email: `ivy-${sfx}@example.test` });
    if (r.status !== 201) throw new Error("create contractor " + r.text);
    const c1 = r.body as { workerId: string; onboardingId: string };
    await mkUser("con", "contractor", co.A, c1.workerId);
    await pool.query(`UPDATE onboarding_steps SET status='completed', completed_at=now() WHERE onboarding_id=$1 AND step_key='account_setup'`, [c1.onboardingId]);
    const con = await login("con");
    await seedSigned(c1, co.A, "contractor_agreement", "contractor_onboarding_agreement", "signed_contractor_agreement");
    await seedSigned(c1, co.A, "w9", "contractor_onboarding_w9", "signed_w9");
    if ((await con.upload("/api/my-onboarding/government-id/front", jpeg(), "front.jpg")).status !== 201) throw new Error("id upload");
    if ((await con.req("PUT", "/api/my-onboarding/emergency-contact", { name: "Rae Contact", relationship: "Sibling", phone: "555 010 7777" })).status !== 200) throw new Error("ec");
    r = await adminA.req("POST", `/api/contractor-onboarding/${c1.onboardingId}/review`, { decision: "approve", confirmIdVerified: true, confirmW9Reviewed: true, confirmationPhrase: "APPROVE ONBOARDING", note: "ok", currentPassword: pw });
    if (r.body?.outcome !== "verified") throw new Error("approve onboarding " + r.text);

    // Signed, proposal-based contract (proposal approved, contract active) with no amount set yet.
    const P1 = (await pool.query(`INSERT INTO contractor_proposals (company_id, contractor_id, proposal_number, title, issue_date, status, amount, subtotal, line_items)
      VALUES ($1,$2,$3,'Paint lobby','2026-12-01','approved',0,0,$4) RETURNING id`, [co.A, c1.workerId, `CP-ZZ-${sfx}`, JSON.stringify([{ description: "Lobby", quantity: 1, rate: 250 }])])).rows[0].id;
    const CON1 = (await pool.query(`INSERT INTO contractor_contracts (company_id, contractor_id, proposal_id, contract_number, title, status, total_value)
      VALUES ($1,$2,$3,$4,'Paint lobby','active',NULL) RETURNING id`, [co.A, c1.workerId, P1, `CON-ZZ-${sfx}`])).rows[0].id;

    console.log("\n— signed contract → draft invoice —");
    r = await adminA.req("POST", "/api/contractor-invoices/from-proposal", { contractId: CON1 });
    check("admin creates the draft invoice from the signed contract", r.status === 201 && r.body?.status === "draft", r.body);
    const INV = r.body.id as string;
    const original = await inv(INV);
    r = await adminA.req("POST", "/api/contractor-invoices/from-proposal", { contractId: CON1 });
    check("a second click does not create a duplicate invoice (409, names the open one)", r.status === 409 && r.body?.code === "OPEN_INVOICE_EXISTS" && r.body.invoiceId === INV, r.body);
    check("exactly one invoice for the contract", (await pool.query(`SELECT count(*)::int n FROM contractor_invoices WHERE contract_id=$1`, [CON1])).rows[0].n === 1);

    console.log("\n— administrator finalization —");
    r = await adminA.req("POST", `/api/contractor-invoices/${INV}/submit`, {});
    check("finalizing a $0 draft fails with an actionable problem list", r.status === 400 && r.body?.code === "INVOICE_NOT_READY" && r.body.problems.some((p: any) => p.code === "amount_required" && p.field === "amount"), r.body);
    check("…and the invoice stays a draft", (await inv(INV)).status === "draft");
    r = await adminB.req("PATCH", `/api/contractor-invoices/${INV}`, { amount: "1" });
    check("other company's admin cannot edit it", r.status === 404, r.status);
    r = await adminA.req("PATCH", `/api/contractor-invoices/${INV}`, { amount: "250.00", notes: "Lobby, two coats", invoiceNumber: original.invoice_number });
    check("admin edits the draft on the contractor's behalf", r.status === 200, r.body);
    const edited = await actions(INV);
    check("the edit is recorded (who + field names)", edited.some((a: any) => a.action_type === "edited_by_administrator" && a.actor_user_id === UID.adminA && JSON.parse(a.metadata_json).fields.includes("amount")), edited);
    r = await adminB.req("POST", `/api/contractor-invoices/${INV}/submit`, {});
    check("other company's admin cannot finalize it", r.status === 404 || r.status === 403, r.status);
    r = await adminA.req("POST", `/api/contractor-invoices/${INV}/submit`, {});
    check("admin finalizes and submits it", r.status === 200 && r.body?.status === "submitted", r.body);
    r = await adminA.req("POST", `/api/contractor-invoices/${INV}/submit`, {});
    check("finalizing twice is refused (409), no second transition", r.status === 409 && (await actions(INV)).filter((a: any) => a.action_type === "submitted").length === 1, r.body);
    const sub = (await actions(INV)).find((a: any) => a.action_type === "submitted");
    check("submission recorded: administrator, on the contractor's behalf, draft → submitted, timestamp", sub?.actor_user_id === UID.adminA && sub.previous_status === "draft" && sub.new_status === "submitted" && JSON.parse(sub.metadata_json).onBehalfOfContractor === true && !!sub.created_at, sub);
    const after = await inv(INV);
    check("invoice number, contract, proposal, line items and contractor preserved",
      after.invoice_number === original.invoice_number && after.contract_id === CON1 && after.contractor_id === c1.workerId && after.proposal_id === original.proposal_id && after.line_items === original.line_items && after.company_id === co.A, after);

    console.log("\n— return to draft for corrections —");
    r = await adminA.req("PATCH", `/api/contractor-invoices/${INV}`, { amount: "999" });
    check("a submitted invoice's amount cannot be edited (409, says how)", r.status === 409 && /Return it to draft/.test(r.body?.message), r.body);
    r = await con.req("PATCH", `/api/contractor-invoices/${INV}`, { notes: "x" });
    check("the contractor cannot edit it while submitted", r.status === 409, r.status);
    r = await adminA.req("POST", `/api/contractor-invoices/${INV}/return-to-draft`, {});
    check("returning needs a reason", r.status === 400 && r.body?.code === "REASON_REQUIRED", r.body);
    r = await adminB.req("POST", `/api/contractor-invoices/${INV}/return-to-draft`, { reason: "x" });
    check("other company's admin cannot return it", r.status === 404 || r.status === 403, r.status);
    r = await con.req("POST", `/api/contractor-invoices/${INV}/return-to-draft`, { reason: "x" });
    check("the contractor cannot return it (admin/manager only)", r.status === 403, r.status);
    r = await adminA.req("POST", `/api/contractor-invoices/${INV}/return-to-draft`, { reason: "Add the second coat line" });
    check("admin returns it to draft", r.status === 200 && r.body?.status === "draft", r.body);
    check("return recorded with the reason", (await actions(INV)).some((a: any) => a.action_type === "returned_to_draft" && a.previous_status === "submitted" && a.notes === "Add the second coat line" && a.actor_user_id === UID.adminA));
    r = await adminA.req("POST", `/api/contractor-invoices/${INV}/approve`, {});
    check("a draft cannot be approved (says to finalize first)", r.status === 409 && /Finalize/.test(r.body?.message), r.body);
    r = await con.req("POST", `/api/contractor-invoices/${INV}/submit`, {});
    check("the contractor can still submit their own draft", r.status === 200 && r.body?.status === "submitted", r.body);

    console.log("\n— approval —");
    r = await adminB.req("POST", `/api/contractor-invoices/${INV}/approve`, {});
    check("other company's admin cannot approve it", r.status === 404 || r.status === 403, r.status);
    r = await con.req("POST", `/api/contractor-invoices/${INV}/approve`, {});
    check("the contractor cannot approve it", r.status === 403, r.status);
    r = await adminA.req("POST", `/api/contractor-invoices/${INV}/approve`, {});
    check("admin approves it (basis: the signed contract, no override needed)", r.status === 200 && r.body?.status === "approved", r.body);
    const ap = (await actions(INV)).find((a: any) => a.action_type === "approved");
    check("approval recorded (who, when, basis) and approved_by/approved_at set", ap?.actor_user_id === UID.adminA && !!(await inv(INV)).approved_at && (await inv(INV)).approved_by === UID.adminA && ["approved_proposal", "active_contract"].includes(JSON.parse(ap.metadata_json).basis), ap);
    r = await adminA.req("POST", `/api/contractor-invoices/${INV}/approve`, {});
    check("approving twice is refused", r.status === 409, r.body);
    r = await adminA.req("POST", `/api/contractor-invoices/${INV}/return-to-draft`, { reason: "x" });
    check("an approved invoice cannot be returned to draft", r.status === 409, r.body);

    console.log("\n— payment and reconciliation —");
    const key = `pay-${sfx}`;
    const pay = (amount: string, k: string) => adminA.req("POST", `/api/contractor-invoices/${INV}/payments`, { amount, paymentMethod: "check", referenceNumber: "1001" }, { "Idempotency-Key": k });
    r = await pay("100.00", key);
    check("partial payment recorded", r.status === 201, r.body);
    const p1 = r.body?.id;
    r = await pay("100.00", key);
    check("replaying the same payment returns it, no duplicate", (r.status === 200 || r.status === 201) && (await pool.query(`SELECT count(*)::int n FROM contractor_payments WHERE invoice_id=$1`, [INV])).rows[0].n === 1, [r.status, r.body?.id, p1]);
    r = await pay("200.00", `pay2-${sfx}`);
    check("over-payment beyond the balance is refused", r.status >= 400 && /exceeds the remaining balance/.test(r.body?.message || ""), r.body);
    r = await adminB.req("POST", `/api/contractor-invoices/${INV}/payments`, { amount: "1", paymentMethod: "check" }, { "Idempotency-Key": `b-${sfx}` });
    check("other company's admin cannot pay it", r.status === 403 || r.status === 404, r.status);
    r = await pay("150.00", `pay3-${sfx}`);
    check("final payment recorded", r.status === 201, r.body);
    const fin = await inv(INV);
    const paid = (await pool.query(`SELECT COALESCE(SUM(amount),0)::numeric s FROM contractor_payments WHERE invoice_id=$1 AND status<>'void'`, [INV])).rows[0].s;
    check("reconciled: status paid, amount_paid = sum of payments = invoice amount, balance 0",
      fin.status === "paid" && Number(fin.amount_paid) === 250 && Number(paid) === 250 && Number(fin.balance_due) === 0, { status: fin.status, amount_paid: fin.amount_paid, balance: fin.balance_due, paid });
    r = await pay("1.00", `pay4-${sfx}`);
    check("a paid invoice takes no further payment", r.status >= 400, r.status);
    r = await adminA.req("POST", "/api/contractor-invoices/from-proposal", { contractId: CON1 });
    check("once the first invoice is paid, a further invoice for the contract can be created", r.status === 201, r.body);
    const INV_NEXT = r.body?.id;

    console.log("\n— invoice generated automatically when a proposal-based contract is signed —");
    const P2 = (await pool.query(`INSERT INTO contractor_proposals (company_id, contractor_id, proposal_number, title, issue_date, status, amount, subtotal)
      VALUES ($1,$2,$3,'Paint hall','2026-12-02','converted_to_contract',400,400) RETURNING *`, [co.A, c1.workerId, `CP-ZY-${sfx}`])).rows[0];
    const CON2 = (await pool.query(`INSERT INTO contractor_contracts (company_id, contractor_id, proposal_id, contract_number, title, status, total_value)
      VALUES ($1,$2,$3,$4,'Paint hall','active',400) RETURNING *`, [co.A, c1.workerId, P2.id, `CON-ZY-${sfx}`])).rows[0];
    const auto = await autoCreateProposalBackedInvoice(CON2, P2, {
      countInvoicesForContractor: async () => Number((await pool.query(`SELECT count(*)::int n FROM contractor_invoices WHERE contractor_id=$1`, [c1.workerId])).rows[0].n),
      findExistingInvoice: async () => (await pool.query(`SELECT * FROM contractor_invoices WHERE contract_id=$1 LIMIT 1`, [CON2.id])).rows[0],
      createInvoice: async (v: Record<string, unknown>) => (await pool.query(
        `INSERT INTO contractor_invoices (company_id, contractor_id, invoice_number, invoice_date, due_date, amount, description, proposal_id, contract_id, proposal_reference, status, is_1099_reportable, documenso_completion_idempotency_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,TRUE,$12) RETURNING *`,
        [v.company_id, v.contractor_id, v.invoice_number, v.invoice_date, v.due_date, v.amount, v.description, v.proposal_id, v.contract_id, v.proposal_reference, v.status, v.documenso_completion_idempotency_key])).rows[0],
      markProposalConverted: async (pid: string, iid: string) => { await pool.query(`UPDATE contractor_proposals SET converted_to_invoice_id=$2 WHERE id=$1`, [pid, iid]); },
    }) as any;
    check("signing creates a submitted invoice", auto?.status === "submitted", auto);
    r = await adminA.req("POST", `/api/contractor-invoices/${auto.id}/return-to-draft`, { reason: "Due date missing" });
    check("admin can return the auto invoice to draft", r.status === 200 && r.body?.status === "draft", r.body);
    r = await adminA.req("POST", `/api/contractor-invoices/${auto.id}/submit`, {});
    check("…and finalize it again (proposal converted to an active contract is billable)", r.status === 200 && r.body?.status === "submitted", r.body);
    if (r.status !== 200) console.error((server!.output().match(/\[Invoice\][^\n]*/g) || []).slice(-3).join("\n"));
    r = await adminA.req("POST", `/api/contractor-invoices/${auto.id}/approve`, {});
    check("approve: the proposal reference is the basis", r.status === 200 && r.body?.status === "approved", r.body);
    r = await adminA.req("POST", `/api/contractor-invoices/${auto.id}/payments`, { amount: "400", paymentMethod: "ach", referenceNumber: "T1" }, { "Idempotency-Key": `auto-${sfx}` });
    check("payment allowed for a converted proposal with an active contract (was blocked before)", r.status === 201 && (await inv(auto.id)).status === "paid", r.body);
    const INVX = (await pool.query(`INSERT INTO contractor_invoices (company_id, contractor_id, invoice_number, invoice_date, amount, contract_id, status) VALUES ($1,$2,$3,'2026-12-20',10,$4,'draft') RETURNING id`, [co.A, c1.workerId, `INV-ZX-${sfx}`, CON2.id])).rows[0].id;
    r = await adminA.req("POST", `/api/contractor-invoices/${INVX}/submit`, {});
    check("budget cap: finalizing past the contract's total is refused with the remaining budget", r.status === 400 && r.body?.code === "BUDGET_EXCEEDED" && r.body.remaining === 0, r.body);
    check("auto invoice keeps its number and links", (await inv(auto.id)).invoice_number === auto.invoice_number && (await inv(auto.id)).contract_id === CON2.id);

    console.log("\n— validation: void contract, override —");
    const CONV = (await pool.query(`INSERT INTO contractor_contracts (company_id, contractor_id, contract_number, title, status, total_value) VALUES ($1,$2,$3,'Old','void',50) RETURNING id`, [co.A, c1.workerId, `CON-ZV-${sfx}`])).rows[0].id;
    const INVV = (await pool.query(`INSERT INTO contractor_invoices (company_id, contractor_id, invoice_number, invoice_date, amount, contract_id, status) VALUES ($1,$2,$3,'2026-12-20',50,$4,'draft') RETURNING id`, [co.A, c1.workerId, `INV-ZV-${sfx}`, CONV])).rows[0].id;
    r = await adminA.req("POST", `/api/contractor-invoices/${INVV}/submit`, {});
    check("a draft on a void contract cannot be finalized, with the reason", r.status === 400 && r.body?.problems?.some((p: any) => p.code === "contract_void"), r.body);
    const INVO = (await pool.query(`INSERT INTO contractor_invoices (company_id, contractor_id, invoice_number, invoice_date, amount, status) VALUES ($1,$2,$3,'2026-12-20',75,'submitted') RETURNING id`, [co.A, c1.workerId, `INV-ZO-${sfx}`])).rows[0].id;
    r = await adminA.req("POST", `/api/contractor-invoices/${INVO}/approve`, {});
    check("no proposal/contract → approval asks for a manager override", r.status === 400 && r.body?.code === "APPROVAL_BASIS_REQUIRED", r.body);
    r = await adminA.req("POST", `/api/contractor-invoices/${INVO}/approve`, { managerOverride: true, overrideReason: "One-off repair" });
    const ov = (await actions(INVO)).find((a: any) => a.action_type === "approved");
    check("override approval is recorded with its reason", r.status === 200 && ov?.notes === "One-off repair" && JSON.parse(ov.metadata_json).basis === "manager_override", ov);

    console.log("\n— Void and Mark as Duplicate unchanged —");
    r = await adminA.req("POST", `/api/contractor-invoices/${INVV}/void`, { reason: "Contract cancelled" });
    check("void still works", r.status === 200 && (await inv(INVV)).status === "voided", r.body);
    r = await adminA.req("POST", `/api/contractor-invoices/${INV_NEXT}/mark-duplicate`, { duplicateOfInvoiceId: INV, reason: "Same work" });
    check("mark as duplicate still works", r.status === 200 && (await inv(INV_NEXT)).status === "rejected_duplicate", r.body);
    const INVB = (await pool.query(`INSERT INTO contractor_invoices (company_id, contractor_id, invoice_number, invoice_date, amount, status) VALUES ($1,$2,$3,'2026-12-20',5,'draft') RETURNING id`, [co.B, c1.workerId, `INV-ZB-${sfx}`])).rows[0].id;
    const INVD = (await pool.query(`INSERT INTO contractor_invoices (company_id, contractor_id, invoice_number, invoice_date, amount, status) VALUES ($1,$2,$3,'2026-12-20',5,'draft') RETURNING id`, [co.A, c1.workerId, `INV-ZD-${sfx}`])).rows[0].id;
    r = await adminA.req("POST", `/api/contractor-invoices/${INVD}/mark-duplicate`, { duplicateOfInvoiceId: INVB, reason: "x" });
    check("cannot mark a duplicate of another company's invoice (404)", r.status === 404 && (await inv(INVD)).status === "draft", r.body);
  } finally {
    if (server) await server.stop();
    const workers = (await pool.query(`SELECT id FROM workers WHERE company_id = ANY($1)`, [companyIds])).rows.map((x: any) => x.id);
    const moreUsers = (await pool.query(`SELECT id FROM users WHERE worker_id = ANY($1) OR company_id = ANY($2)`, [workers, companyIds])).rows.map((x: any) => x.id);
    const allUsers = [...new Set([...userIds, ...moreUsers])];
    await pool.query(`DELETE FROM session WHERE sess->>'userId' = ANY($1)`, [allUsers]).catch(() => {});
    for (const [q, params] of [
      [`DELETE FROM expense_approval_actions WHERE company_id = ANY($1)`, [companyIds]],
      [`DELETE FROM contractor_payments WHERE company_id = ANY($1)`, [companyIds]],
      [`DELETE FROM contractor_invoices WHERE company_id = ANY($1)`, [companyIds]],
      [`DELETE FROM contractor_contracts WHERE company_id = ANY($1)`, [companyIds]],
      [`DELETE FROM contractor_proposals WHERE company_id = ANY($1)`, [companyIds]],
      [`DELETE FROM contractor_notifications WHERE company_id = ANY($1) OR worker_id = ANY($2)`, [companyIds, workers]],
      [`DELETE FROM employee_contacts WHERE worker_id = ANY($1)`, [workers]],
      [`DELETE FROM private_document_access_log WHERE company_id = ANY($1)`, [companyIds]],
      [`DELETE FROM private_personnel_documents WHERE company_id = ANY($1)`, [companyIds]],
      [`DELETE FROM documenso_signature_requests WHERE company_id = ANY($1)`, [companyIds]],
      [`DELETE FROM onboarding_audit_log WHERE company_id = ANY($1)`, [companyIds]],
      [`DELETE FROM onboarding_steps WHERE company_id = ANY($1)`, [companyIds]],
      [`DELETE FROM worker_onboarding WHERE company_id = ANY($1)`, [companyIds]],
      [`DELETE FROM authorization_audit_log WHERE company_id = ANY($1) OR actor_user_id = ANY($2)`, [companyIds, allUsers]],
      [`DELETE FROM employee_number_counters WHERE company_id = ANY($1)`, [companyIds]],
    ] as [string, unknown[]][]) await pool.query(q, params).catch((e) => console.error("cleanup:", e.message));
    if (allUsers.length) await cascadeDelete(pool, "users", allUsers);
    if (workers.length) await cascadeDelete(pool, "workers", workers);
    if (companyIds.length) await cascadeDelete(pool, "companies", companyIds);
    await pool.query(`DELETE FROM tenant_companies WHERE company_id = ANY($1)`, [companyIds]);
    if (tenantIds.length) await cascadeDelete(pool, "tenants", tenantIds);
    const residue = [
      ...await verifyZeroResidue(pool, "companies", companyIds), ...await verifyZeroResidue(pool, "users", allUsers),
      ...await verifyZeroResidue(pool, "workers", workers), ...await verifyZeroResidue(pool, "tenants", tenantIds),
    ];
    for (const d of [dir, jobDir]) fs.rmSync(d, { recursive: true, force: true });
    check("zero fixture residue", residue.length === 0, residue);
    await pool.end();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
