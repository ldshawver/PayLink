/**
 * Contractor eligibility + repair of manually created contractors.
 * Real server (in-process harness) + DISPOSABLE database + temporary private
 * and upload folders. Proves, for the ten regression cases:
 *   1 manually created invoice contractor  → contractor checklist, no employee steps
 *   2 manually created hourly contractor   → same, classified hourly
 *   3 contractor added through Contractor Onboarding → unchanged, no second onboarding
 *   4 employee                              → no contractor onboarding, not applicable
 *   5 contractor with completed compliance  → bids and invoices
 *   6 contractor with genuinely outstanding items → browse yes, bid 403 with the specific items
 *   7 documents never delivered             → "cannot be sent" with an actionable message
 *   8 multiple companies (same tenant / other tenant)
 *   9 unauthorized cross-company access     → 404, nothing written
 *  10 existing contractor repair            → same worker, login, number; no duplicates
 * plus: evidence that does not name the active file never opens the gate, the
 * repair actions are audited, and an existing-contractor waiver is not ended silently.
 *
 *   TEST_DATABASE_URL=<disposable db> npx tsx tests/contractor-eligibility-db.test.ts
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
const GATE = "CONTRACTOR_ONBOARDING_INCOMPLETE";
const CONTRACTOR_STEPS = ["account_setup", "admin_review", "contractor_agreement", "emergency_contact", "government_id", "w9"];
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
  private headers(method: string, json: boolean) {
    const h: Record<string, string> = {};
    if (this.jar.size) h.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
    if (json) h["content-type"] = "application/json";
    const t = this.jar.get("csrf_token");
    if (method !== "GET" && t) h["x-csrf-token"] = decodeURIComponent(t);
    return h;
  }
  async req(method: string, p: string, body?: unknown) {
    const res = await fetch(`${this.base}${p}`, { method, headers: this.headers(method, body !== undefined), body: body !== undefined ? JSON.stringify(body) : undefined, redirect: "manual" });
    this.absorb(res);
    const text = await res.text(); let json: any; try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: res.status, body: json, text };
  }
  async upload(p: string, file: Buffer, filename: string, type = "image/jpeg") {
    const fd = new FormData(); fd.append("file", new Blob([file], { type }), filename);
    const res = await fetch(`${this.base}${p}`, { method: "POST", headers: this.headers("POST", false), body: fd, redirect: "manual" });
    this.absorb(res);
    const text = await res.text(); let json: any; try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: res.status, body: json, text };
  }
}
const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(1500)]);
const pdf = (tag: string) => Buffer.from(`%PDF-1.4\n% ${tag}\n%%EOF\n`);

async function main() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) { console.log("TEST_DATABASE_URL not set — skipping contractor eligibility DB tests (0 run)."); return; }
  for (const p of FORBIDDEN) if (p.test(url)) throw new Error("TEST_DATABASE_URL looks like staging/production. Refusing.");
  if (process.env.DATABASE_URL && process.env.DATABASE_URL === url) throw new Error("TEST_DATABASE_URL equals DATABASE_URL. Refusing.");
  const pool = new Pool({ connectionString: url, max: 4 });
  const dbName = (await pool.query("SELECT current_database() n")).rows[0].n as string;
  if (FORBIDDEN.some((p) => p.test(dbName))) throw new Error("protected database name");
  for (const m of ["0042_contractor_onboarding_esign", "0043_private_personnel_documents", "0044_contractor_onboarding_esign_events"]) {
    await pool.query(fs.readFileSync(path.join(process.cwd(), `migrations/${m}.sql`), "utf8").replace(/^\\set .*$/m, ""));
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "elig-private-"));
  const jobDir = fs.mkdtempSync(path.join(os.tmpdir(), "elig-jobs-"));
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "elig-uploads-"));
  for (const k of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "OPENAI_API_KEY", "XAI_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS", "DOCUMENSO_URL", "MYPAYLINK_DOCUMENSO_API_KEY", "STRIPE_SECRET_KEY", "CONTRACTOR_ONBOARDING_ESIGN_ENABLED"]) delete process.env[k];
  Object.assign(process.env, { PRIVATE_DOCUMENT_ENCRYPTION_KEY: crypto.randomBytes(32).toString("base64"), PRIVATE_DOCUMENT_DIR: dir, PRIVATE_STORAGE_DIR: jobDir, UPLOAD_DIR: uploadDir });

  const sfx = crypto.randomBytes(3).toString("hex");
  const companyIds: string[] = [], userIds: string[] = [], tenantIds: string[] = [];
  const pw = `Pw-${sfx}-elig`; const pwHash = await bcrypt.hash(pw, 10);
  const co: Record<string, string> = {}; const U: Record<string, string> = {};
  let server: Awaited<ReturnType<typeof startTestServer>> | undefined;
  const mkTenant = async (key: string) => (await pool.query(`INSERT INTO tenants (name, slug, status) VALUES ($1,$1,'active') RETURNING id`, [`zz-elig-${key.toLowerCase()}-${sfx}`])).rows[0].id as string;
  const mkCompany = async (key: string, tenant: string, primary = true) => {
    const c = crypto.randomUUID(); co[key] = c; companyIds.push(c);
    await pool.query(`INSERT INTO companies (id, name, subscription_status) VALUES ($1,$2,'active')`, [c, `ZZ ELIG ${key} ${sfx}`]);
    await pool.query(`INSERT INTO tenant_companies (tenant_id, company_id, is_primary) VALUES ($1,$2,$3)`, [tenant, c, primary]);
  };
  const mkUser = async (key: string, role: string, company: string | null, workerId: string | null = null) => {
    const u = crypto.randomUUID(); U[key] = `zz_elig_${key}_${sfx}`; userIds.push(u);
    await pool.query(`INSERT INTO users (id, username, password, role, company_id, worker_id, is_active) VALUES ($1,$2,$3,$4,$5,$6,true)`, [u, U[key], pwHash, role, company, workerId]);
    return u;
  };
  const login = async (key: string) => {
    const d = new Device(server!.baseUrl);
    const r = await d.req("POST", "/api/auth/login", { username: U[key], password: pw });
    if (r.status !== 200) throw new Error(`login ${key} ${r.status} ${r.text.slice(0, 200)}`);
    await d.req("GET", "/api/auth/me"); return d;
  };
  const count = async (q: string, p: unknown[]) => (await pool.query(q, p)).rows[0].n as number;
  const steps = async (workerId: string) => (await pool.query(`SELECT s.step_key, s.status FROM onboarding_steps s JOIN worker_onboarding o ON o.id = s.onboarding_id WHERE o.worker_id=$1 ORDER BY s.step_key`, [workerId])).rows as { step_key: string; status: string }[];
  const legacyDoc = async (workerId: string, name: string, type: string, bytes: Buffer, ext = "pdf") => {
    const file = `${Date.now()}-${crypto.randomInt(1e9)}.${ext}`;
    fs.writeFileSync(path.join(uploadDir, file), bytes);
    return (await pool.query(`INSERT INTO worker_documents (worker_id, name, document_type, file_url) VALUES ($1,$2,$3,$4) RETURNING id`, [workerId, name, type, `/uploads/${file}`])).rows[0].id as string;
  };

  try {
    const tA = await mkTenant("A"), tB = await mkTenant("B"); tenantIds.push(tA, tB);
    await mkCompany("A", tA); await mkCompany("A2", tA, false); await mkCompany("B", tB);
    await mkUser("adminA", "admin", co.A); await mkUser("adminB", "admin", co.B);
    server = await startTestServer(url);
    const adminA = await login("adminA"), adminB = await login("adminB");
    const deadline = new Date(Date.now() + 7 * 864e5).toISOString();
    const mkPost = async (d: Device, title: string) => {
      const p = await d.req("POST", "/api/job-posts", { workerClassification: "contractor", scheduleType: "one_time", title, summary: "Two coats", scopeOfWork: "Walls", compensationType: "fixed_bid", compensationMax: 5000, applicationDeadline: deadline });
      if (p.status !== 201) throw new Error("post " + p.text);
      const pub = await d.req("POST", `/api/job-posts/${p.body.id}/publish`, {});
      if (pub.status !== 200) throw new Error("publish " + pub.text);
      return p.body.id as string;
    };
    const postA = await mkPost(adminA, "Paint lobby"), postA2b = await mkPost(adminA, "Paint hall"), postB = await mkPost(adminB, "Paint B");
    const bid = (d: Device, post: string) => d.req("POST", `/api/job-posts/${post}/bids`, { scopeAndDeliverables: "Scope", estimatedHours: 10, proposedAmount: "4000" });

    // ── 10. existing contractor (Trevor's shape): active, PIN-style 'employee' login, no onboarding ──
    console.log("\n— 10. existing manually created contractor, before repair —");
    const trevor = crypto.randomUUID();
    await pool.query(`INSERT INTO workers (id, company_id, first_name, last_name, worker_type, contractor_type, worker_group, status, is_active, employee_number)
                      VALUES ($1,$2,'ZZ','Existing${sfx}','contractor','invoice','invoiced_contractor','active',true,'2616')`, [trevor, co.A]);
    await pool.query(`INSERT INTO employee_contacts (worker_id, contact_type, name, relationship, phone) VALUES ($1,'emergency','Rae Contact','Sibling','555 010 7777')`, [trevor]);
    const trevorUser = await mkUser("trevor", "employee", co.A, trevor);
    const agreementDoc = await legacyDoc(trevor, "Agreement - signed", "Contractor Agreement", pdf("agreement"));
    const w9Doc = await legacyDoc(trevor, "fw9", "W-9 Taxpayer ID (Contractor)", pdf("w9"));
    const jpgDoc = await legacyDoc(trevor, "photo", "Other", jpeg(), "pdf");
    const tv = await login("trevor");
    const before = { workers: await count(`SELECT count(*)::int n FROM workers WHERE company_id=$1`, [co.A]), users: await count(`SELECT count(*)::int n FROM users WHERE worker_id=$1`, [trevor]) };
    let r = await tv.req("GET", "/api/job-posts/available");
    check("10: existing contractor can browse the job board", r.status === 200 && JSON.stringify(r.body).includes(postA), [r.status]);
    r = await bid(tv, postA);
    check("10: bid denied with onboarding_not_started (the reported defect)", r.status === 403 && r.body?.code === GATE && r.body.missing.includes("onboarding_not_started"), r.body);
    r = await tv.req("GET", "/api/my-contractor-eligibility");
    check("10: own eligibility explains it: onboarding never started, browse yes, submit no",
      r.status === 200 && r.body.onboarding.state === "not_started" && r.body.jobBoard.canBrowse && !r.body.jobBoard.canSubmitProposals && /never started/.test(r.body.restrictionReason) && !("adminActions" in r.body), r.body);
    check("10: …and says the documents were never sent", r.body?.deliveries?.every((d: any) => d.state === "not_sent" && /never sent/i.test(d.message)), r.body?.deliveries);
    r = await adminA.req("GET", `/api/workers/${trevor}/contractor-eligibility`);
    check("10: admin sees the same reason and the start action", r.status === 200 && r.body.adminActions.includes("start_onboarding") && r.body.documentsOnFile.length === 3 && !JSON.stringify(r.body).includes("/uploads/"), r.body);

    console.log("\n— 9. unauthorized cross-company access —");
    const fpBefore = await count(`SELECT count(*)::int n FROM worker_onboarding WHERE worker_id=$1`, [trevor]);
    r = await adminB.req("GET", `/api/workers/${trevor}/contractor-eligibility`);
    check("9: other company's admin cannot read eligibility (404)", r.status === 404, r.status);
    r = await adminB.req("POST", `/api/workers/${trevor}/contractor-onboarding/start`, {});
    check("9: other company's admin cannot start onboarding (404) and nothing is written", r.status === 404 && await count(`SELECT count(*)::int n FROM worker_onboarding WHERE worker_id=$1`, [trevor]) === fpBefore, r.status);
    r = await tv.req("POST", `/api/workers/${trevor}/contractor-onboarding/start`, {});
    check("9: the contractor cannot start their own onboarding (admin only)", r.status === 403, r.status);
    r = await tv.req("GET", `/api/job-posts/${postB}`);
    check("9: contractor cannot open another tenant's job post", r.status === 404 || r.status === 403, r.status);
    r = await bid(tv, postB);
    check("9: …nor bid on it", r.status === 403 || r.status === 404, r.status);

    console.log("\n— existing-worker onboarding deadlock (\"A worker with this email already exists\") —");
    const dee = crypto.randomUUID(); const deeEmail = `dee-${sfx}@example.test`;
    await pool.query(`INSERT INTO workers (id, company_id, first_name, last_name, email, worker_type, contractor_type, worker_group, status, is_active, employee_number)
                      VALUES ($1,$2,'Dee','Existing${sfx}',$3,'contractor','invoice','invoiced_contractor','active',true,'2701')`, [dee, co.A, deeEmail]);
    await mkUser("dee", "employee", co.A, dee);
    const deeCounts = async () => ({ w: await count(`SELECT count(*)::int n FROM workers WHERE company_id=$1`, [co.A]), u: await count(`SELECT count(*)::int n FROM users WHERE worker_id=$1`, [dee]) });
    const deeBefore = await deeCounts();
    r = await adminA.req("POST", "/api/contractor-onboarding", { firstName: "Dee", lastName: "Again", email: deeEmail.toUpperCase() });
    check("deadlock: Contractor Onboarding add → 409 with the existing worker and 'start' (not a dead end)",
      r.status === 409 && r.body?.code === "duplicate_email" && r.body.existingWorker?.workerId === dee && r.body.existingWorker.nextAction === "start"
      && r.body.existingWorker.employeeNumber === "2701" && r.body.existingWorker.onboardingId === null, r.body);
    r = await adminA.req("POST", "/api/contractor-onboarding/full", { companyId: co.A, firstName: "Dee", lastName: "Again", email: deeEmail, phone: "555 010 1234", contractorKind: "invoice" });
    check("deadlock: Full onboarding add → same answer, before any document-readiness error", r.status === 409 && r.body?.code === "duplicate_email" && r.body.existingWorker?.nextAction === "start", r.body);
    check("deadlock: nothing created (no duplicate worker or login)", JSON.stringify(await deeCounts()) === JSON.stringify(deeBefore));
    r = await adminB.req("POST", "/api/contractor-onboarding", { firstName: "Dee", lastName: "Other", email: deeEmail });
    check("deadlock: another company's admin never sees company A's worker", r.status !== 409 && !JSON.stringify(r.body ?? {}).includes(dee), [r.status, r.body]);
    r = await adminA.req("GET", `/api/workers/${dee}/contractor-eligibility`);
    check("deadlock: the panel flags the employee-role sign-in on a contractor", r.body?.account?.roleMismatch === true && r.body.account.loginRole === "employee", r.body?.account);
    r = await adminA.req("POST", `/api/workers/${dee}/contractor-onboarding/start`, {});
    check("deadlock: Start onboarding (the #309 endpoint) → 201", r.status === 201 && r.body.outcome === "started", r.body);
    const deeOnb = r.body.onboardingId;
    const [s1, s2] = await Promise.all([1, 2].map(() => adminA.req("POST", `/api/workers/${dee}/contractor-onboarding/start`, {})));
    check("deadlock: repeated (concurrent) starts are idempotent", [s1, s2].every((x) => x.status === 200 && x.body.onboardingId === deeOnb)
      && await count(`SELECT count(*)::int n FROM worker_onboarding WHERE worker_id=$1`, [dee]) === 1, [s1.body, s2.body]);
    r = await adminA.req("POST", "/api/contractor-onboarding", { firstName: "Dee", lastName: "Again", email: deeEmail });
    check("deadlock: adding again now offers 'resume' for the same onboarding", r.status === 409 && r.body.existingWorker?.nextAction === "resume" && r.body.existingWorker.onboardingId === deeOnb, r.body);
    check("deadlock: number kept, still one worker and one login", (await pool.query(`SELECT employee_number FROM workers WHERE id=$1`, [dee])).rows[0].employee_number === "2701" && JSON.stringify(await deeCounts()) === JSON.stringify(deeBefore));
    const w2 = crypto.randomUUID(); const empEmail = `emp-${sfx}@example.test`;
    await pool.query(`INSERT INTO workers (id, company_id, first_name, last_name, email, worker_type, status, is_active, pay_rate) VALUES ($1,$2,'Wes','Employee${sfx}',$3,'employee','active',true,'20')`, [w2, co.A, empEmail]);
    r = await adminA.req("POST", "/api/contractor-onboarding", { firstName: "Wes", lastName: "Employee", email: empEmail });
    check("deadlock: an existing W-2 employee is identified as such (view only, no contractor start)", r.status === 409 && r.body.existingWorker?.nextAction === "employee", r.body);

    before.workers = await count(`SELECT count(*)::int n FROM workers WHERE company_id=$1`, [co.A]); // the fixtures above added workers on purpose

    console.log("\n— 10. repair —");
    r = await adminA.req("POST", `/api/workers/${trevor}/contractor-onboarding/start`, {});
    check("10: admin starts onboarding for the existing contractor → 201", r.status === 201 && r.body.outcome === "started", r.body);
    const tvOnb = r.body.onboardingId as string;
    r = await adminA.req("POST", `/api/workers/${trevor}/contractor-onboarding/start`, {});
    check("10: starting again is idempotent (200 already_started, same id)", r.status === 200 && r.body.outcome === "already_started" && r.body.onboardingId === tvOnb, r.body);
    check("10: no duplicate worker, login or onboarding; number unchanged",
      await count(`SELECT count(*)::int n FROM workers WHERE company_id=$1`, [co.A]) === before.workers
      && await count(`SELECT count(*)::int n FROM users WHERE worker_id=$1`, [trevor]) === before.users
      && await count(`SELECT count(*)::int n FROM worker_onboarding WHERE worker_id=$1`, [trevor]) === 1
      && (await pool.query(`SELECT employee_number, status, is_active FROM workers WHERE id=$1`, [trevor])).rows[0].employee_number === "2616");
    const st = await steps(trevor);
    check("10: only contractor steps (no W-4, I-9, payroll or timeclock steps)", JSON.stringify(st.map((s) => s.step_key)) === JSON.stringify(CONTRACTOR_STEPS), st);
    check("10: existing login and emergency contact recognised; nothing document-based pre-completed",
      st.find((s) => s.step_key === "account_setup")?.status === "completed" && st.find((s) => s.step_key === "emergency_contact")?.status === "completed"
      && ["contractor_agreement", "w9", "government_id", "admin_review"].every((k) => st.find((s) => s.step_key === k)?.status === "not_started"), st);
    check("10: start audited", await count(`SELECT count(*)::int n FROM onboarding_audit_log WHERE onboarding_id=$1 AND event_type='existing_contractor_onboarding_started'`, [tvOnb]) === 1);
    r = await bid(tv, postA);
    check("10: bid still denied, now with the specific items (not 'not started')", r.status === 403 && !r.body.missing.includes("onboarding_not_started")
      && ["contractor_agreement", "w9", "government_id", "admin_review"].every((c) => r.body.missing.includes(c)) && !r.body.missing.includes("emergency_contact"), r.body);

    console.log("\n— 7. documents never delivered (e-signature off on this server) —");
    r = await adminA.req("GET", `/api/workers/${trevor}/contractor-eligibility`);
    check("7: delivery says it cannot be sent and what to do instead", r.body?.deliveries?.length === 2 && r.body.deliveries.every((d: any) => d.state === "unavailable" && /upload it to their Documents and verify/.test(d.message) && d.canSend === false), r.body?.deliveries);
    r = await tv.req("GET", "/api/my-contractor-eligibility");
    check("6/7: contractor gets a link for what they can finish (ID); undeliverable documents are the administrator's, with no dead link", r.status === 200
      && r.body.requirements.find((x: any) => x.code === "government_id")?.contractorLink === "/app/my-onboarding"
      && ["contractor_agreement", "w9"].every((c) => { const x = r.body.requirements.find((y: any) => y.code === c); return x?.contractorLink === null && x.owner === "administrator" && /must send this document/.test(x.detail); })
      && r.body.requirements.find((x: any) => x.code === "emergency_contact")?.state === "met", r.body?.requirements);
    r = await tv.req("GET", "/api/my-onboarding");
    check("10: My Onboarding opens for a contractor whose login has the employee role", r.status === 200 && r.body.onboardingId === tvOnb, r.status);

    console.log("\n— verify already-signed copies on file —");
    const v = (body: Record<string, unknown>) => adminA.req("POST", `/api/contractor-onboarding/${tvOnb}/verify-existing-document`, { note: "Checked signature and name", confirmSigned: true, currentPassword: pw, ...body });
    r = await v({ step: "w9", workerDocumentId: w9Doc, currentPassword: "wrong" });
    check("verify needs the admin's password", r.status === 403 && r.body?.code === "reauth_failed", r.body);
    r = await v({ step: "w9", workerDocumentId: w9Doc, confirmSigned: false });
    check("verify needs the explicit confirmation", r.status === 400, r.body);
    r = await v({ step: "w9", workerDocumentId: jpgDoc });
    check("a non-PDF is refused", r.status === 415, r.body);
    r = await adminB.req("POST", `/api/contractor-onboarding/${tvOnb}/verify-existing-document`, { step: "w9", workerDocumentId: w9Doc, note: "x", confirmSigned: true, currentPassword: pw });
    check("9: another company's admin cannot verify (404)", r.status === 404, r.status);
    r = await tv.req("POST", `/api/contractor-onboarding/${tvOnb}/verify-existing-document`, { step: "w9", workerDocumentId: w9Doc, note: "x", confirmSigned: true, currentPassword: pw });
    check("the contractor cannot verify their own documents", r.status === 403, r.status);
    r = await v({ step: "w9", workerDocumentId: w9Doc });
    check("admin verifies the W-9 on file → verified", r.status === 200 && r.body.outcome === "verified", r.body);
    r = await v({ step: "w9", workerDocumentId: w9Doc });
    check("verifying again is idempotent", r.status === 200 && r.body.outcome === "already_verified", r.body);
    r = await v({ step: "contractor_agreement", workerDocumentId: agreementDoc });
    check("admin verifies the agreement on file → verified", r.status === 200 && r.body.outcome === "verified", r.body);
    check("both copies are now encrypted private documents", await count(`SELECT count(*)::int n FROM private_personnel_documents WHERE worker_id=$1 AND status='active' AND document_kind IN ('signed_w9','signed_contractor_agreement')`, [trevor]) === 2);
    check("verification audited with ids only (no note, no file path)",
      (await pool.query(`SELECT after_json FROM onboarding_audit_log WHERE onboarding_id=$1 AND event_type='existing_signed_document_verified'`, [tvOnb])).rows.every((x: any) => !/Checked|uploads/.test(x.after_json))
      && await count(`SELECT count(*)::int n FROM onboarding_audit_log WHERE onboarding_id=$1 AND event_type='existing_signed_document_verified'`, [tvOnb]) === 2);
    r = await bid(tv, postA);
    check("6: still denied: ID and approval are genuinely outstanding (W-9 awaits approval review)", r.status === 403 && r.body.missing.includes("government_id") && r.body.missing.includes("admin_review")
      && !r.body.missing.includes("contractor_agreement"), r.body?.missing);
    r = await tv.req("GET", "/api/my-contractor-eligibility");
    check("6: contractor sees the W-9 as waiting for review, the ID as theirs to do", r.body?.requirements?.find((x: any) => x.code === "w9")?.state === "submitted"
      && r.body.requirements.find((x: any) => x.code === "government_id")?.contractorLink === "/app/my-onboarding", r.body?.requirements);

    console.log("\n— evidence counts only for the active file and an admin record —");
    const agr = (await pool.query(`SELECT id FROM private_personnel_documents WHERE worker_id=$1 AND document_kind='signed_contractor_agreement' AND status='active'`, [trevor])).rows[0].id;
    await pool.query(`UPDATE private_personnel_documents SET status='superseded' WHERE id=$1`, [agr]);
    r = await adminA.req("GET", `/api/workers/${trevor}/contractor-eligibility`);
    check("verified copy no longer active (superseded) → agreement outstanding again", r.body?.gateMissing?.includes("contractor_agreement"), r.body?.gateMissing);
    await pool.query(`UPDATE private_personnel_documents SET status='active' WHERE id=$1`, [agr]);
    await pool.query(`INSERT INTO onboarding_audit_log (company_id, worker_id, onboarding_id, actor_user_id, actor_type, event_type, after_json) VALUES ($1,$2,$3,NULL,'system','existing_signed_document_verified',$4)`,
      [co.A, trevor, tvOnb, JSON.stringify({ step: "government_id", privateDocumentId: agr })]);
    r = await adminA.req("GET", `/api/workers/${trevor}/contractor-eligibility`);
    check("a non-admin verification record changes nothing", r.body?.gateMissing?.includes("government_id") && !r.body.gateMissing.includes("contractor_agreement"), r.body?.gateMissing);

    console.log("\n— 5. completed compliance —");
    r = await tv.upload("/api/my-onboarding/government-id/front", jpeg(), "front.jpg");
    check("contractor (employee-role login) uploads their ID", r.status === 201, r.body);
    r = await adminA.req("POST", `/api/contractor-onboarding/${tvOnb}/review`, { decision: "approve", confirmIdVerified: true, confirmW9Reviewed: true, confirmationPhrase: "APPROVE ONBOARDING", note: "Checked", currentPassword: pw });
    check("approval refused while the contractor has no email (ADI)", r.status === 409 && r.body?.findings?.some((f: any) => f.code === "missing_email"), r.body);
    await pool.query(`UPDATE workers SET email=$2 WHERE id=$1`, [trevor, `existing-${sfx}@example.test`]);
    r = await adminA.req("POST", `/api/contractor-onboarding/${tvOnb}/review`, { decision: "approve", confirmIdVerified: true, confirmW9Reviewed: true, confirmationPhrase: "APPROVE ONBOARDING", note: "Checked", currentPassword: pw });
    check("admin approves through the normal review", r.body?.outcome === "verified", r.body);
    const after = (await pool.query(`SELECT employee_number, status, is_active FROM workers WHERE id=$1`, [trevor])).rows[0];
    check("10: number, status and the same login preserved", after.employee_number === "2616" && after.status === "active" && after.is_active === true
      && await count(`SELECT count(*)::int n FROM users WHERE worker_id=$1 AND is_active`, [trevor]) === before.users, after);
    check("10: verified → the misclassified employee-role login is now contractor (same user id), audited",
      (await pool.query(`SELECT role FROM users WHERE id=$1`, [trevorUser])).rows[0]?.role === "contractor"
      && await count(`SELECT count(*)::int n FROM onboarding_audit_log WHERE onboarding_id=$1 AND event_type='login_role_corrected'`, [tvOnb]) === 1);
    r = await adminA.req("POST", "/api/contractor-onboarding", { firstName: "ZZ", lastName: "Again", email: `existing-${sfx}@example.test` });
    check("10: adding the verified contractor again offers 'verified' (view), not a new record", r.status === 409 && r.body.existingWorker?.nextAction === "verified", r.body);
    await pool.query(`UPDATE users SET role='employee' WHERE id=$1`, [trevorUser]);
    r = await adminA.req("POST", `/api/workers/${trevor}/contractor-onboarding/start`, {});
    check("10: for an already-verified contractor, Correct to Contractor (idempotent start) fixes the role", r.status === 200 && r.body.outcome === "already_started"
      && (await pool.query(`SELECT role FROM users WHERE id=$1`, [trevorUser])).rows[0]?.role === "contractor", r.body);
    r = await bid(tv, postA);
    check("5: contractor submits a proposal → 201", r.status === 201, r.body);
    r = await tv.req("POST", "/api/contractor-invoices", { amount: "10", invoiceDate: "2026-12-24" });
    check("5: contractor creates an invoice → 201", r.status === 201, [r.status, r.body?.message]);
    r = await tv.req("GET", "/api/my-contractor-eligibility");
    check("5: no restriction left (card disappears)", r.body?.gateMissing?.length === 0 && r.body.restrictionReason === null && r.body.jobBoard.canSubmitProposals && r.body.invoicing.canCreate, r.body);

    console.log("\n— 8. multiple companies —");
    r = await bid(tv, postA2b);
    check("8: same company, second post → 201", r.status === 201, r.body);
    await pool.query(`INSERT INTO company_user_access (user_id, company_id, role, is_active) SELECT id, $2, 'admin', true FROM users WHERE username=$1`, [U.adminA, co.A2]);
    const postSib = (await adminA.req("POST", "/api/job-posts", { companyId: co.A2, workerClassification: "contractor", scheduleType: "one_time", title: "Sibling", summary: "s", scopeOfWork: "s", compensationType: "fixed_bid", compensationMax: 10, applicationDeadline: deadline }));
    if (postSib.status === 201) {
      await adminA.req("POST", `/api/job-posts/${postSib.body.id}/publish`, {});
      r = await bid(tv, postSib.body.id);
      check("8: sibling company in the same single tenant → allowed", r.status === 201, r.body);
    } else check("8: sibling-company post created", false, [postSib.status, postSib.body]);
    r = await bid(tv, postB);
    check("8/9: other tenant's post → still refused", r.status === 403 || r.status === 404, r.status);

    console.log("\n— 1/2/4. manual creation on the Workers page —");
    const mkWorker = (body: Record<string, unknown>) => adminA.req("POST", "/api/workers", { companyId: co.A, firstName: "ZZ", ...body });
    r = await mkWorker({ lastName: `Invoice${sfx}`, workerType: "contractor", contractorType: "invoice" });
    const inv = r.body?.id as string;
    check("1: invoice contractor created with its onboarding started", r.status === 201 && !!r.body.contractorOnboarding?.onboardingId, r.body?.contractorOnboarding);
    const invSteps = await steps(inv);
    check("1: contractor steps only", JSON.stringify(invSteps.map((s) => s.step_key)) === JSON.stringify(CONTRACTOR_STEPS), invSteps);
    r = await adminA.req("GET", `/api/workers/${inv}/contractor-eligibility`);
    check("1: classified invoice; restriction names the outstanding items, not 'never started'", r.body?.classification?.label === "Invoice-based independent contractor"
      && r.body.onboarding.state === "in_progress" && !r.body.gateMissing.includes("onboarding_not_started") && /^Outstanding:/.test(r.body.restrictionReason ?? ""), r.body);
    r = await mkWorker({ lastName: `Hourly${sfx}`, workerType: "contractor", contractorType: "hourly", payRate: "40" });
    const hr = r.body?.id as string;
    check("2: hourly contractor created with its onboarding started", r.status === 201 && !!r.body.contractorOnboarding?.onboardingId);
    r = await adminA.req("GET", `/api/workers/${hr}/contractor-eligibility`);
    check("2: classified hourly", r.body?.classification?.label === "Hourly independent contractor", r.body?.classification);
    r = await mkWorker({ lastName: `Employee${sfx}`, workerType: "employee", payRate: "25" });
    const emp = r.body?.id as string;
    check("4: employee gets no contractor onboarding", r.status === 201 && !r.body.contractorOnboarding && await count(`SELECT count(*)::int n FROM worker_onboarding WHERE worker_id=$1`, [emp]) === 0, r.body);
    r = await adminA.req("GET", `/api/workers/${emp}/contractor-eligibility`);
    check("4: contractor requirements do not apply to an employee", r.status === 200 && r.body.applicable === false, r.body);
    r = await adminA.req("POST", `/api/workers/${emp}/contractor-onboarding/start`, {});
    check("4: contractor onboarding cannot be started for an employee", r.status === 409 && r.body?.code === "not_contractor", r.body);
    await mkUser("emp", "employee", co.A, emp);
    const empD = await login("emp");
    r = await empD.req("GET", "/api/my-contractor-eligibility");
    check("4: an employee's own eligibility → 404", r.status === 404, r.status);
    r = await empD.req("GET", "/api/my-onboarding");
    check("4: an employee cannot open contractor My Onboarding", r.status === 404, r.status);

    console.log("\n— 3. contractor added through Contractor Onboarding —");
    r = await adminA.req("POST", "/api/contractor-onboarding", { firstName: "Self", lastName: `Onboard${sfx}`, email: `self-${sfx}@example.test` });
    const self = r.body as { workerId: string; onboardingId: string };
    check("3: existing flow still creates the pending contractor", r.status === 201 && !!self.onboardingId, r.body);
    r = await adminA.req("POST", `/api/workers/${self.workerId}/contractor-onboarding/start`, {});
    check("3: start returns the existing onboarding (no second checklist)", r.status === 200 && r.body.outcome === "already_started" && r.body.onboardingId === self.onboardingId, r.body);
    r = await adminA.req("GET", `/api/workers/${self.workerId}/contractor-eligibility`);
    check("3: inactive pending contractor: no browse, reason = not active", r.body?.jobBoard?.canBrowse === false && r.body.activation.active === false && /not active/.test(r.body.jobBoard.reason), r.body?.jobBoard);

    console.log("\n— existing-contractor waiver (migration 0049) is not ended silently —");
    const hasEx = (await pool.query(`SELECT to_regclass('public.contractor_gate_legacy_exemptions') IS NOT NULL ok`)).rows[0].ok;
    if (hasEx) {
      const ex = crypto.randomUUID();
      await pool.query(`INSERT INTO workers (id, company_id, first_name, last_name, worker_type, contractor_type, status, is_active) VALUES ($1,$2,'ZZ','Exempt${sfx}','contractor','invoice','active',true)`, [ex, co.A]);
      await pool.query(`INSERT INTO contractor_gate_legacy_exemptions (worker_id, company_id, source) VALUES ($1,$2,'test')`, [ex, co.A]);
      r = await adminA.req("GET", `/api/workers/${ex}/contractor-eligibility`);
      check("exempt contractor: eligibility shows the waiver and no outstanding documents", r.body?.onboarding?.state === "legacy_exempt" && r.body.gateMissing.length === 0 && r.body.requirements.length === 1, r.body);
      r = await adminA.req("POST", `/api/workers/${ex}/contractor-onboarding/start`, {});
      check("starting onboarding for an exempt contractor needs confirmation", r.status === 409 && r.body?.code === "legacy_exemption_active", r.body);
      r = await adminA.req("POST", `/api/workers/${ex}/contractor-onboarding/start`, { confirmEndsLegacyExemption: true });
      check("…and starts once confirmed", r.status === 201, r.body);
    } else check("(legacy exemptions table absent in this database — skipped)", true);

    console.log("\n— merged duplicate record + cancelled onboarding (lifecycle) —");
    const surv = crypto.randomUUID(), dupW = crypto.randomUUID();
    const survEmail = `zz-surv-${sfx}@example.test`, dupEmail = `zz-dup-${sfx}@example.test`;
    await pool.query(`INSERT INTO workers (id, company_id, first_name, last_name, worker_type, contractor_type, status, is_active, employee_number, work_email)
                      VALUES ($1,$2,'ZZ','Merge${sfx}','contractor','invoice','active',true,'2790',$3)`, [surv, co.A, survEmail]);
    await pool.query(`INSERT INTO workers (id, company_id, first_name, last_name, worker_type, contractor_type, status, is_active, email)
                      VALUES ($1,$2,'ZZ','Merge${sfx}','contractor','invoice','terminated',false,$3)`, [dupW, co.A, dupEmail]);
    const dupOnb = (await pool.query(`INSERT INTO worker_onboarding (company_id, worker_id, worker_type, package_key, status, started_at)
                      VALUES ($1,$2,'contractor','contractor_hub_v2','cancelled',NOW()) RETURNING id`, [co.A, dupW])).rows[0].id as string;
    await pool.query(`INSERT INTO onboarding_steps (onboarding_id, company_id, worker_id, step_key, step_type, title, sequence, required, status, assigned_to_role)
                      VALUES ($1,$2,$3,'w9','document','W-9',1,true,'not_started','worker'), ($1,$2,$3,'contractor_agreement','document','Agreement',2,true,'not_started','worker')`, [dupOnb, co.A, dupW]);
    await pool.query(`INSERT INTO onboarding_audit_log (company_id, worker_id, onboarding_id, actor_type, event_type, after_json)
                      VALUES ($1,$2,$3,'system','worker_records_merged',$4)`, [co.A, dupW, dupOnb, JSON.stringify({ survivorWorkerId: surv, archivedWorkerId: dupW })]);
    r = await adminA.req("GET", `/api/workers/${dupW}/contractor-eligibility`);
    check("archived duplicate: lifecycle archived_duplicate naming the surviving worker number", r.body?.lifecycle?.state === "archived_duplicate" && r.body.lifecycle.closed === true
      && r.body.lifecycle.mergedInto?.workerId === surv && r.body.lifecycle.mergedInto?.employeeNumber === "2790", r.body?.lifecycle);
    check("archived duplicate: cancelled onboarding is not shown as in progress", r.body?.onboarding?.state === "not_started" && r.body.onboarding.onboardingId === null, r.body?.onboarding);
    check("archived duplicate: only action is to open the surviving record; nothing sendable",
      JSON.stringify(r.body?.adminActions) === JSON.stringify(["open_surviving_record"]) && r.body.deliveries.every((d: any) => d.canSend === false), r.body?.adminActions);
    r = await adminA.req("POST", `/api/workers/${dupW}/contractor-onboarding/start`, {});
    check("archived duplicate: start onboarding refused (409 archived_duplicate), nothing created",
      r.status === 409 && r.body?.code === "archived_duplicate" && await count(`SELECT count(*)::int n FROM worker_onboarding WHERE worker_id=$1`, [dupW]) === 1, r.body);
    for (const [label, path, body] of [
      ["send W-9", `/api/contractor-onboarding/${dupOnb}/esign/w9`, {}],
      ["send invite", `/api/contractor-onboarding/${dupOnb}/invite`, {}],
      ["verify existing copy", `/api/contractor-onboarding/${dupOnb}/verify-existing-document`, { step: "w9", workerDocumentId: crypto.randomUUID(), note: "x", confirmSigned: true, currentPassword: pw }],
      ["approve", `/api/contractor-onboarding/${dupOnb}/review`, { decision: "approve", currentPassword: pw }],
    ] as [string, string, unknown][]) {
      r = await adminA.req("POST", path, body);
      check(`cancelled onboarding: ${label} refused with 409 onboarding_closed`, r.status === 409 && r.body?.code === "onboarding_closed", { status: r.status, body: r.body });
    }
    check("archived duplicate stays terminated (never reactivated)", (await pool.query(`SELECT status::text s, is_active a FROM workers WHERE id=$1`, [dupW])).rows[0].s === "terminated");
    r = await adminA.req("GET", `/api/contractor-onboarding?companyId=${co.A}`);
    const listed = JSON.stringify(r.body ?? "");
    check("onboarding list omits the cancelled onboarding", r.status === 200 && !listed.includes(dupOnb), r.status);
    r = await adminA.req("POST", "/api/contractor-onboarding", { firstName: "ZZ", lastName: `Merge${sfx}`, email: dupEmail });
    check("re-adding with the archived duplicate's email points at the surviving record, no new worker",
      r.status === 409 && r.body?.existingWorker?.workerId === surv && r.body.existingWorker.nextAction === "start"
      && await count(`SELECT count(*)::int n FROM workers WHERE company_id=$1 AND last_name=$2`, [co.A, `Merge${sfx}`]) === 2, r.body);
    r = await adminA.req("GET", `/api/workers/${surv}/contractor-eligibility`);
    check("surviving record: active lifecycle, email + company shown, start offered",
      r.body?.lifecycle?.state === "active" && r.body.identity?.email === survEmail && /ZZ ELIG A /.test(r.body.identity?.companyName ?? "") && r.body.adminActions.includes("start_onboarding"), { l: r.body?.lifecycle, i: r.body?.identity });
    r = await adminB.req("GET", `/api/workers/${dupW}/contractor-eligibility`);
    check("other company cannot read the archived record", r.status === 404 || r.status === 403, r.status);
    const fresh = crypto.randomUUID();
    await pool.query(`INSERT INTO workers (id, company_id, first_name, last_name, worker_type, contractor_type, status, is_active) VALUES ($1,$2,'ZZ','Fresh${sfx}','contractor','hourly','inactive_temporary',false)`, [fresh, co.A]);
    r = await adminA.req("GET", `/api/workers/${fresh}/contractor-eligibility`);
    check("new contractor awaiting onboarding shows pending onboarding, not terminated", r.body?.lifecycle?.state === "pending_onboarding" && r.body.lifecycle.closed === false, r.body?.lifecycle);

    console.log("\n— PIN sign-in on a worker linked to a platform account and a company login —");
    const pinW = crypto.randomUUID(), pin = String(crypto.randomInt(100000, 999999));
    await pool.query(`INSERT INTO workers (id, company_id, first_name, last_name, worker_type, status, is_active, employee_number, pin)
                      VALUES ($1,$2,'ZZ','Pin${sfx}','employee','active',true,'2791',$3)`, [pinW, co.A, pin]);
    const platU = crypto.randomUUID(), coU = crypto.randomUUID(); userIds.push(platU, coU);
    await pool.query(`INSERT INTO users (id, username, password, role, company_id, worker_id, is_active, created_at) VALUES ($1,$2,$3,'platform_super_admin',NULL,$4,true, NOW() - interval '1 day')`, [platU, `zz_plat_${sfx}`, await bcrypt.hash(`other-${sfx}`, 10), pinW]);
    await pool.query(`INSERT INTO users (id, username, password, role, company_id, worker_id, is_active) VALUES ($1,$2,$3,'admin',$4,$5,true)`, [coU, `zz_pinco_${sfx}`, await bcrypt.hash(pin, 10), co.A, pinW]);
    const pd = new Device(server!.baseUrl);
    r = await pd.req("POST", "/api/auth/pin-login", { employeeNumber: "2791", pin });
    check("PIN sign-in opens the company login, never the platform account", r.status === 200 && r.body?.id === coU && r.body.role === "admin", { status: r.status, id: r.body?.id === platU ? "PLATFORM" : r.body?.id });
    await pool.query(`UPDATE users SET is_active = false WHERE id = $1`, [coU]);
    await pool.query(`UPDATE users SET worker_id = NULL WHERE id = $1`, [coU]);
    r = await new Device(server!.baseUrl).req("POST", "/api/auth/pin-login", { employeeNumber: "2791", pin });
    check("worker linked only to a platform account: PIN sign-in refused (403), no login created",
      r.status === 403 && await count(`SELECT count(*)::int n FROM users WHERE worker_id=$1`, [pinW]) === 1, { status: r.status, body: r.body });
  } finally {
    if (server) await server.stop();
    const workers = (await pool.query(`SELECT id FROM workers WHERE company_id = ANY($1)`, [companyIds])).rows.map((x: any) => x.id);
    const moreUsers = (await pool.query(`SELECT id FROM users WHERE worker_id = ANY($1) OR company_id = ANY($2)`, [workers, companyIds])).rows.map((x: any) => x.id);
    const allUsers = [...new Set([...userIds, ...moreUsers])];
    await pool.query(`DELETE FROM session WHERE sess->>'userId' = ANY($1)`, [allUsers]).catch(() => {});
    for (const [q, params] of [
      [`DELETE FROM employee_contacts WHERE worker_id = ANY($1)`, [workers]],
      [`DELETE FROM worker_documents WHERE worker_id = ANY($1)`, [workers]],
      [`DELETE FROM private_document_access_log WHERE company_id = ANY($1)`, [companyIds]],
      [`DELETE FROM private_personnel_documents WHERE company_id = ANY($1)`, [companyIds]],
      [`DELETE FROM documenso_signature_requests WHERE company_id = ANY($1)`, [companyIds]],
      [`DELETE FROM onboarding_audit_log WHERE company_id = ANY($1)`, [companyIds]],
      [`DELETE FROM onboarding_steps WHERE company_id = ANY($1)`, [companyIds]],
      [`DELETE FROM worker_onboarding WHERE company_id = ANY($1)`, [companyIds]],
      [`DELETE FROM contractor_gate_legacy_exemptions WHERE company_id = ANY($1)`, [companyIds]],
      [`DELETE FROM authorization_audit_log WHERE company_id = ANY($1) OR actor_user_id = ANY($2)`, [companyIds, allUsers]],
      [`DELETE FROM employee_number_counters WHERE company_id = ANY($1)`, [companyIds]],
      [`DELETE FROM company_user_access WHERE company_id = ANY($1)`, [companyIds]],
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
    for (const d of [dir, jobDir, uploadDir]) fs.rmSync(d, { recursive: true, force: true });
    check("zero fixture residue", residue.length === 0 && !fs.existsSync(dir) && !fs.existsSync(uploadDir), residue);
    await pool.end();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
