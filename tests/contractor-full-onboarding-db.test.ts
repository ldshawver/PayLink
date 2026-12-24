/**
 * Contractor onboarding — "Full (new relationship + docs)", end to end.
 * Real server + DISPOSABLE database + local Documenso STAND-IN + temporary
 * private folder. SMTP/Twilio/AI keys are removed, so nothing can leave the
 * machine; every Documenso request is captured and inspected.
 *
 * Covers: company dropdown scoping, create in a chosen company, W-9 with the
 * requester prefilled (never a TIN), agreement with the company representative
 * first, completion requiring both signatures, structured capture into the
 * employee record with conflicts held for review, tenant isolation, privacy.
 *
 *   TEST_DATABASE_URL=<disposable db with 0041> npx tsx tests/contractor-full-onboarding-db.test.ts
 */
import { Pool } from "pg";
import crypto from "node:crypto";
import http from "node:http";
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
  else { failed++; console.error(`  ✗  ${name}${detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 500)}` : ""}`); }
}
const PDF = (tag: string) => Buffer.from(`%PDF-1.7\n% signed ${tag}\n${crypto.randomBytes(32).toString("hex")}\n%%EOF\n`);
const FAKE_SSN = "123-45-6789";

type Doc = { id: string; status: string; templateId: number | null; recipients: any[]; fields: any[]; pdf: Buffer | null; body: any };
const TEMPLATE_FIELDS: Record<string, any[]> = {
  "202": [
    { id: 501, type: "TEXT", fieldMeta: { label: "paylink.requester" } },
    { id: 502, type: "TEXT", fieldMeta: { label: "paylink.tin" } },
    { id: 503, type: "SIGNATURE", fieldMeta: null },
  ],
  "101": [
    { id: 601, type: "TEXT", fieldMeta: { label: "paylink.company_name" } },
    { id: 602, type: "TEXT", fieldMeta: { label: "paylink.contractor_name" } },
    { id: 603, type: "TEXT", fieldMeta: { label: "paylink.contractor_phone" } },
  ],
};

/** Slots of the stand-in templates: company signer 1 then contractor 2 (sequential); 7 = a single-signer slot. */
const TEMPLATE_SETUP = { templateMeta: { signingOrder: "SEQUENTIAL" }, recipients: [{ id: 1, role: "SIGNER", signingOrder: 1 }, { id: 2, role: "SIGNER", signingOrder: 2 }, { id: 7, role: "SIGNER", signingOrder: 3 }] };

function startStandIn(): Promise<{ url: string; docs: Map<string, Doc>; calls: { method: string; path: string; body: any }[]; close(): Promise<void> }> {
  return new Promise((resolve) => {
    const docs = new Map<string, Doc>(); const calls: { method: string; path: string; body: any }[] = []; let n = 0;
    const server = http.createServer((req, res) => {
      let raw = ""; req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const p = (req.url || "").replace(/^\/api\/v2/, "");
        let body: any; try { body = raw ? JSON.parse(raw) : undefined; } catch { body = raw; }
        calls.push({ method: req.method!, path: p, body });
        const send = (s: number, j: unknown, type = "application/json") => { res.writeHead(s, { "content-type": type }); res.end(type === "application/json" ? JSON.stringify(j) : j as Buffer); };
        let m = /^\/template\/([A-Za-z0-9_-]+)$/.exec(p);
        if (req.method === "GET" && m) return TEMPLATE_FIELDS[m[1]] ? send(200, { id: Number(m[1]), fields: TEMPLATE_FIELDS[m[1]], ...TEMPLATE_SETUP }) : send(404, { message: "no template" });
        if (req.method === "POST" && p === "/template/use") {
          const id = `env_${++n}`;
          docs.set(id, { id, status: "PENDING", templateId: body.templateId, body, fields: [], pdf: null,
            recipients: body.recipients.map((r: any, i: number) => ({ id: 900 + i, email: r.email, name: r.name, signingOrder: r.signingOrder ?? null, token: `tok${n}x${i}`, signingStatus: "NOT_SIGNED" })) });
          const d = docs.get(id)!; return send(200, { id, status: d.status, recipients: d.recipients });
        }
        m = /^\/envelope\/item\/item_([^/]+)\/download$/.exec(p);
        if (req.method === "GET" && m && docs.has(m[1])) { const d = docs.get(m[1])!; return d.pdf ? send(200, d.pdf, "application/pdf") : send(404, { message: "no file" }); }
        m = /^\/envelope\/([^/]+)$/.exec(p);
        if (req.method === "GET" && m && docs.has(m[1])) {
          const d = docs.get(m[1])!;
          return send(200, { id: d.id, status: d.status, templateId: d.templateId, recipients: d.recipients, fields: d.fields, envelopeItems: [{ id: `item_${d.id}` }] });
        }
        return send(404, { message: "not found" });
      });
    });
    server.listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${(server.address() as any).port}`, docs, calls, close: () => new Promise((r) => server.close(() => r())) }));
  });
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
  if (!url) { console.log("TEST_DATABASE_URL not set — skipping contractor full onboarding DB tests (0 run)."); return; }
  for (const p of FORBIDDEN) if (p.test(url)) throw new Error("TEST_DATABASE_URL looks like staging/production. Refusing.");
  if (process.env.DATABASE_URL && process.env.DATABASE_URL === url) throw new Error("TEST_DATABASE_URL equals DATABASE_URL. Refusing.");
  const pool = new Pool({ connectionString: url, max: 4 });
  const dbName = (await pool.query("SELECT current_database() n")).rows[0].n as string;
  if (FORBIDDEN.some((p) => p.test(dbName))) throw new Error("protected database name");
  for (const m of ["0042_contractor_onboarding_esign", "0043_private_personnel_documents", "0044_contractor_onboarding_esign_events", "0048_contractor_full_onboarding"]) {
    const sqlText = fs.readFileSync(path.join(process.cwd(), `migrations/${m}.sql`), "utf8").replace(/^\\set .*$/m, "");
    await pool.query(sqlText); await pool.query(sqlText);
  }
  check("0048 applied twice → one ledger row", (await pool.query(`SELECT count(*)::int n FROM paylink_migrations.applied WHERE version='0048'`)).rows[0].n === 1);
  const badKey = await pool.query(`INSERT INTO contractor_onboarding_field_captures (company_id, worker_id, onboarding_id, signature_request_id, document_kind, field_key, outcome)
    VALUES ('x','x','x','x','w9','ssn','applied')`).then(() => "inserted", (e) => e.code);
  check("schema refuses a tax-id capture key", badKey === "23514" || badKey === "23503", badKey);

  const standIn = await startStandIn();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "full-onb-test-"));
  const SECRET = `whsec-${crypto.randomBytes(8).toString("hex")}`;
  for (const k of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "OPENAI_API_KEY", "XAI_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS", "SENDGRID_API_KEY", "RESEND_API_KEY",
                   "MYPAYLINK_DOCUMENSO_BASE_URL", "DOCUMENSO_BASE_URL", "DOCUMENSO_API_KEY", "MYPAYLINK_DOCUMENSO_WEBHOOK_SECRET", "APP_BASE_URL"]) delete process.env[k];
  Object.assign(process.env, {
    DOCUMENSO_URL: standIn.url, MYPAYLINK_DOCUMENSO_API_KEY: "standin-key", DOCUMENSO_WEBHOOK_SECRET: SECRET, CONTRACTOR_ONBOARDING_ESIGN_ENABLED: "true",
    PRIVATE_DOCUMENT_ENCRYPTION_KEY: crypto.randomBytes(32).toString("base64"), PRIVATE_DOCUMENT_DIR: dir,
  });

  const sfx = crypto.randomBytes(3).toString("hex");
  const companyIds: string[] = [], userIds: string[] = [], tenantIds: string[] = [];
  const pw = `Pw-${sfx}-full`; const pwHash = await bcrypt.hash(pw, 10);
  const co: Record<string, string> = {}; const U: Record<string, string> = {}; const UID: Record<string, string> = {};
  let server: Awaited<ReturnType<typeof startTestServer>> | undefined;
  const mkCompany = async (key: string, addr: boolean) => {
    const c = crypto.randomUUID(); co[key] = c; companyIds.push(c);
    await pool.query(`INSERT INTO companies (id, name, legal_name, address, city, state, zip, subscription_status) VALUES ($1,$2,$3,$4,$5,$6,$7,'active')`,
      [c, `ZZ FULL ${key} ${sfx}`, addr ? `ZZ Full ${key} LLC ${sfx}` : null, addr ? "1 Main St" : null, addr ? "Springfield" : null, addr ? "IL" : null, addr ? "62701" : null]);
    const t = (await pool.query(`INSERT INTO tenants (name, slug, status) VALUES ($1,$1,'active') RETURNING id`, [`zz-full-${key.toLowerCase()}-${sfx}`])).rows[0].id;
    tenantIds.push(t);
    await pool.query(`INSERT INTO tenant_companies (tenant_id, company_id, is_primary) VALUES ($1,$2,true)`, [t, c]);
  };
  const mkUser = async (key: string, role: string, company: string | null, email: string | null) => {
    const u = crypto.randomUUID(); U[key] = `zz_full_${key}_${sfx}`; UID[key] = u; userIds.push(u);
    await pool.query(`INSERT INTO users (id, username, password, role, company_id, is_active, email, first_name, last_name) VALUES ($1,$2,$3,$4,$5,true,$6,$7,'Rep')`,
      [u, U[key], pwHash, role, company, email, key]);
  };
  const login = async (key: string) => {
    const d = new Device(server!.baseUrl);
    const r = await d.req("POST", "/api/auth/login", { username: U[key], password: pw });
    if (r.status !== 200) throw new Error(`login ${key} ${r.status}`);
    await d.req("GET", "/api/auth/me"); return d;
  };
  const hook = async (docId: string) => {
    const body = JSON.stringify({ event: "DOCUMENT_COMPLETED", payload: { id: docId }, createdAt: new Date().toISOString() });
    const res = await fetch(`${server!.baseUrl}/api/webhooks/documenso/onboarding`, { method: "POST", headers: { "content-type": "application/json", "x-documenso-secret": SECRET }, body });
    return res.json() as Promise<any>;
  };
  const templateUses = () => standIn.calls.filter((c) => c.method === "POST" && c.path === "/template/use");

  try {
    await mkCompany("A", true); await mkCompany("B", true); await mkCompany("C", false); await mkCompany("D", true);
    await mkUser("adminA", "admin", co.A, `admina-${sfx}@example.test`);
    await mkUser("repA", "manager", co.A, `repa-${sfx}@example.test`);
    await mkUser("mgrA", "manager", co.A, null);
    await mkUser("adminB", "admin", co.B, `adminb-${sfx}@example.test`);
    // Admin-equivalent roles that requireRole("admin") admits (owner, tenant_*): the dropdown must not be empty for them.
    await mkUser("ownerB", "owner", co.B, `ownerb-${sfx}@example.test`);
    await mkUser("tadminD", "tenant_admin", co.D, `tadmind-${sfx}@example.test`);
    await pool.query(`INSERT INTO company_user_access (user_id, company_id, role, is_active) VALUES ($1,$2,'admin',true), ($1,$3,'employee',true)`, [UID.adminA, co.C, co.D]);
    server = await startTestServer(url);
    // An administrator signs for the company only with signing authority.
    await pool.query(`INSERT INTO company_signing_authority (company_id, user_id, granted_by_user_id, grant_reason) VALUES ($1,$2,$2,'test seed')`, [co.A, UID.adminA]);
    const adminA = await login("adminA"), adminB = await login("adminB"), repA = await login("repA");

    console.log("\n— settings: company signer —");
    let r = await adminA.req("PUT", "/api/contractor-onboarding/esign-templates/w9", { templateId: "202", templateRecipientId: "7", enabled: true });
    check("W-9 template saved", r.status === 200, r.body);
    r = await adminA.req("PUT", "/api/contractor-onboarding/esign-templates/contractor_agreement", { templateId: "101", templateRecipientId: "2", countersignerRecipientId: "2", enabled: true });
    check("company signer slot = contractor slot → 400", r.status === 400, r.body);
    r = await adminA.req("PUT", "/api/contractor-onboarding/esign-templates/contractor_agreement", { templateId: "101", templateRecipientId: "2", countersignerRecipientId: "1x/", enabled: true });
    check("invalid company signer slot → 400", r.status === 400, r.body);
    r = await adminA.req("PUT", "/api/contractor-onboarding/esign-templates/contractor_agreement", { templateId: "101", templateRecipientId: "2", countersignerRecipientId: "1", enabled: true });
    check("agreement saved with company signer slot 1", r.status === 200 && r.body.countersignerRecipientId === "1", r.body);

    console.log("\n— company dropdown —");
    r = await adminA.req("GET", "/api/contractor-onboarding/companies");
    const ids = (r.body || []).map((c: any) => c.id);
    check("lists home company + admin-granted company only", r.status === 200 && ids.includes(co.A) && ids.includes(co.C) && !ids.includes(co.B) && !ids.includes(co.D), r.body);
    check("flags the company without an address", r.body.find((c: any) => c.id === co.C)?.hasAddress === false && r.body.find((c: any) => c.id === co.A)?.hasAddress === true);
    r = await repA.req("GET", "/api/contractor-onboarding/companies");
    check("manager cannot use the create flow → 403", r.status === 403, r.status);
    {
      const ownerB = await login("ownerB"), tadminD = await login("tadminD");
      r = await ownerB.req("GET", "/api/contractor-onboarding/companies");
      const ob = (r.body || []).map((c: any) => c.id);
      check("owner role sees their home company (was empty)", r.status === 200 && ob.length === 1 && ob[0] === co.B, r.body);
      r = await tadminD.req("GET", "/api/contractor-onboarding/companies");
      const td = (r.body || []).map((c: any) => c.id);
      check("tenant_admin role sees their home company only", r.status === 200 && td.length === 1 && td[0] === co.D, r.body);
    }

    console.log("\n— create: validation + authorization —");
    const email = `ana-${sfx}@example.test`;
    const good = { firstName: "Ana", lastName: `Lopez${sfx}`, email, phone: "555 555 0100", companyId: co.A };
    r = await adminA.req("POST", "/api/contractor-onboarding/full", good, { csrf: false });
    check("no CSRF → 403", r.status === 403, r.status);
    r = await repA.req("POST", "/api/contractor-onboarding/full", good);
    check("manager → 403", r.status === 403, r.status);
    for (const [name, body] of [["no phone", { ...good, phone: "" }], ["bad phone", { ...good, phone: "call me" }], ["bad email", { ...good, email: "nope" }], ["no company", { ...good, companyId: "" }]] as const) {
      r = await adminA.req("POST", "/api/contractor-onboarding/full", body);
      check(`${name} → 400`, r.status === 400, r.body);
    }
    for (const k of ["B", "D"]) {
      r = await adminA.req("POST", "/api/contractor-onboarding/full", { ...good, companyId: co[k] });
      // B is refused earlier by the global tenant guard (403); D passes it (employee grant) and is refused by the admin check (404).
      check(`company ${k} (${k === "B" ? "no access" : "employee-only grant"}) → refused, nothing created`,
        k === "B" ? r.status === 403 || r.status === 404 : r.status === 404 && r.body?.code === "company_not_allowed", r.body);
    }
    check("…no worker created and nothing sent so far", (await pool.query(`SELECT count(*)::int n FROM workers WHERE lower(email)=$1`, [email])).rows[0].n === 0 && templateUses().length === 0);

    console.log("\n— create: Full flow —");
    r = await adminA.req("POST", "/api/contractor-onboarding/full", good);
    check("201 with both documents sent", r.status === 201 && r.body.documents?.w9?.outcome === "sent" && r.body.documents?.contractor_agreement?.outcome === "sent", r.body);
    const c1 = r.body as { workerId: string; onboardingId: string; employeeNumber: string; invite: any };
    check("account invitation attempted (SMTP absent here → reported, not thrown)", c1.invite && typeof c1.invite.outcome === "string", c1.invite);
    const w = (await pool.query(`SELECT company_id, phone, email, status, is_active, employee_number FROM workers WHERE id=$1`, [c1.workerId])).rows[0];
    check("worker in company A, phone formatted, inactive until verified, no number until approval", w.company_id === co.A && w.phone === "(555) 555-0100" && w.is_active === false && w.status === "inactive_temporary" && w.employee_number === null && c1.employeeNumber === null, w);
    const steps = (await pool.query(`SELECT step_key, status FROM onboarding_steps WHERE onboarding_id=$1`, [c1.onboardingId])).rows;
    check("checklist includes government ID upload; W-9 + agreement in progress before account setup",
      steps.some((s: any) => s.step_key === "government_id") && steps.find((s: any) => s.step_key === "w9").status === "in_progress"
      && steps.find((s: any) => s.step_key === "contractor_agreement").status === "in_progress" && steps.find((s: any) => s.step_key === "account_setup").status !== "completed", steps);
    const [w9Call, agrCall] = templateUses();
    check("W-9: sent to the contractor only", w9Call.body.templateId === 202 && w9Call.body.recipients.length === 1 && w9Call.body.recipients[0].email === email, w9Call.body.recipients);
    check("W-9: requester box prefilled with company legal name + address", JSON.stringify(w9Call.body.prefillFields) === JSON.stringify([{ id: 501, type: "text", value: `ZZ Full A LLC ${sfx}\n1 Main St, Springfield, IL 62701` }]), w9Call.body.prefillFields);
    check("W-9: the TIN field is never prefilled", !JSON.stringify(w9Call.body).includes("502"));
    check("agreement: the admin who created it signs first (slot 1), contractor second (slot 2)",
      agrCall.body.templateId === 101 && agrCall.body.recipients.length === 2
      && agrCall.body.recipients[0].id === 1 && agrCall.body.recipients[0].email === `admina-${sfx}@example.test` && agrCall.body.recipients[0].signingOrder === 1
      && agrCall.body.recipients[1].id === 2 && agrCall.body.recipients[1].email === email && agrCall.body.recipients[1].signingOrder === 2, agrCall.body.recipients);
    check("agreement: company + contractor fields prefilled",
      JSON.stringify(agrCall.body.prefillFields?.map((f: any) => [f.id, f.value])) === JSON.stringify([[601, `ZZ Full A LLC ${sfx}`], [602, `Ana Lopez${sfx}`], [603, "(555) 555-0100"]]), agrCall.body.prefillFields);
    check("both documents distributed by Documenso", w9Call.body.distributeDocument === true && agrCall.body.distributeDocument === true);
    r = await adminA.req("POST", "/api/contractor-onboarding/full", good);
    check("same email again → 409, nothing else sent", r.status === 409 && r.body.code === "duplicate_email" && templateUses().length === 2, r.body);
    const created = (await pool.query(`SELECT after_json FROM onboarding_audit_log WHERE onboarding_id=$1 AND event_type='contractor_created'`, [c1.onboardingId])).rows[0].after_json;
    check("audit marks the full flow, without names/emails/phone", /"flow":"full"/.test(created) && !created.includes("@") && !created.includes("Ana") && !created.includes("555"), created);

    console.log("\n— create in a granted company without an address —");
    r = await adminA.req("POST", "/api/contractor-onboarding/full", { ...good, email: `cy-${sfx}@example.test`, companyId: co.C });
    // Readiness is checked BEFORE anything is created: company C has no templates.
    check("company C has no templates → 409 documents_not_ready, per-document reasons",
      r.status === 409 && r.body.code === "documents_not_ready" && r.body.documents?.w9?.code === "template_not_configured"
        && r.body.documents?.contractor_agreement?.code === "template_not_configured", r.body);
    const wc = (await pool.query(`SELECT count(*)::int n FROM workers WHERE lower(email)=$1`, [`cy-${sfx}@example.test`])).rows[0];
    check("…no contractor record, number or onboarding was created", wc.n === 0, wc);
    check("…and nothing went to Documenso", templateUses().length === 2, templateUses().length);

    console.log("\n— completion: both signatures required —");
    const agrDoc = [...standIn.docs.values()].find((d) => d.templateId === 101)!;
    Object.assign(agrDoc, { status: "COMPLETED", pdf: PDF(agrDoc.id) });
    agrDoc.recipients = agrDoc.recipients.map((x: any) => ({ ...x, signingStatus: x.email === email ? "SIGNED" : "NOT_SIGNED" }));
    let h = await hook(agrDoc.id);
    check("contractor signed but representative did not → verification_failed", h.outcome === "verification_failed", h);
    check("…agreement step not completed", (await pool.query(`SELECT status FROM onboarding_steps WHERE onboarding_id=$1 AND step_key='contractor_agreement'`, [c1.onboardingId])).rows[0].status !== "completed");
    r = await adminA.req("POST", `/api/contractor-onboarding/${c1.onboardingId}/esign/contractor_agreement`);
    check("agreement can be sent again (creator first again)", r.status === 200 && templateUses().at(-1)!.body.recipients[0].email === `admina-${sfx}@example.test` && templateUses().at(-1)!.body.recipients[0].signingOrder === 1, r.body);
    const agr2 = [...standIn.docs.values()].at(-1)!;
    const contractorRid = String(agr2.recipients.find((x: any) => x.email === email).id), repRid = String(agr2.recipients.find((x: any) => x.email !== email).id);
    Object.assign(agr2, {
      status: "COMPLETED", pdf: PDF(agr2.id),
      recipients: agr2.recipients.map((x: any) => ({ ...x, signingStatus: "SIGNED" })),
      fields: [
        { id: 1, type: "TEXT", recipientId: contractorRid, customText: "9 Oak Ave", inserted: true, fieldMeta: { label: "paylink.address" } },
        { id: 2, type: "TEXT", recipientId: contractorRid, customText: "Springfield", inserted: true, fieldMeta: { label: "paylink.city" } },
        { id: 3, type: "TEXT", recipientId: contractorRid, customText: "(555) 555-0199", inserted: true, fieldMeta: { label: "paylink.phone" } },
        { id: 4, type: "TEXT", recipientId: contractorRid, customText: FAKE_SSN, inserted: true, fieldMeta: { label: "paylink.ssn" } },
        { id: 5, type: "TEXT", recipientId: repRid, customText: "Suite 100", inserted: true, fieldMeta: { label: "paylink.address2" } },
        { id: 6, type: "TEXT", recipientId: contractorRid, customText: "Ana Builds", inserted: true, fieldMeta: { label: "paylink.business_name" } },
      ],
    });
    h = await hook(agr2.id);
    check("both signed → completed", h.outcome === "completed", h);
    const wa = (await pool.query(`SELECT address, address_2, city, phone FROM workers WHERE id=$1`, [c1.workerId])).rows[0];
    check("empty address/city filled from the signed agreement", wa.address === "9 Oak Ave" && wa.city === "Springfield", wa);
    check("different phone NOT overwritten", wa.phone === "(555) 555-0100", wa);
    check("representative's field never written to the contractor", wa.address_2 === null, wa);
    const caps = (await pool.query(`SELECT field_key, outcome FROM contractor_onboarding_field_captures WHERE onboarding_id=$1 ORDER BY field_key`, [c1.onboardingId])).rows;
    check("captures: address/city applied, phone conflict, business name recorded",
      JSON.stringify(caps.map((c: any) => `${c.field_key}:${c.outcome}`)) === JSON.stringify(["address:applied", "business_name:recorded", "city:applied", "phone:conflict"]), caps);
    const all = JSON.stringify((await pool.query(`SELECT * FROM contractor_onboarding_field_captures`)).rows) + JSON.stringify((await pool.query(`SELECT after_json FROM onboarding_audit_log WHERE onboarding_id=$1`, [c1.onboardingId])).rows);
    check("the SSN value is stored nowhere in captures or audit", !all.includes(FAKE_SSN));
    r = await adminA.req("GET", `/api/contractor-onboarding/${c1.onboardingId}/assessment`);
    check("ADI blocks approval on the unresolved conflict", r.status === 200 && r.body.findings.some((f: any) => f.code === "field_conflict_phone" && f.severity === "blocking"), r.body?.findings);
    check("…and its message holds no values", !JSON.stringify(r.body.findings).includes("0199"));

    console.log("\n— documents: contractor and company rep —");
    r = await repA.req("GET", `/api/contractor-onboarding/${c1.onboardingId}/private-documents`);
    const signed = (r.body?.documents || []).find((d: any) => d.kind === "signed_contractor_agreement" || d.documentKind === "signed_contractor_agreement");
    check("a company manager lists the signed agreement", r.status === 200 && !!signed, r.body);
    const docId = signed?.id;
    const view = await fetch(`${server.baseUrl}/api/private-documents/${docId}`, { headers: { cookie: [...repA.jar].map(([k, v]) => `${k}=${v}`).join("; ") } });
    const pdf = Buffer.from(await view.arrayBuffer());
    check("…and can open it inline (view/print) as a PDF", view.status === 200 && pdf.subarray(0, 5).toString() === "%PDF-" && /inline/.test(view.headers.get("content-disposition") || ""), view.status);
    const dl = await fetch(`${server.baseUrl}/api/private-documents/${docId}?download=1`, { headers: { cookie: [...repA.jar].map(([k, v]) => `${k}=${v}`).join("; ") } });
    check("…and download it", dl.status === 200 && /attachment/.test(dl.headers.get("content-disposition") || ""), dl.status);
    const other = await fetch(`${server.baseUrl}/api/private-documents/${docId}`, { headers: { cookie: [...adminB.jar].map(([k, v]) => `${k}=${v}`).join("; ") } });
    check("another company's admin → 404", other.status === 404, other.status);

    console.log("\n— conflict resolution —");
    r = await adminB.req("GET", `/api/contractor-onboarding/${c1.onboardingId}/captures`);
    check("other company: the onboarding answers as missing (404), no captured values", r.status === 404 && !JSON.stringify(r.body).includes("0199"), r.body);
    r = await adminA.req("GET", `/api/contractor-onboarding/${c1.onboardingId}/captures`);
    const phoneCap = (r.body || []).find((c: any) => c.key === "phone");
    check("admin sees document value next to the record", phoneCap?.value === "(555) 555-0199" && phoneCap?.current === "(555) 555-0100", phoneCap);
    r = await adminB.req("POST", `/api/contractor-onboarding/captures/${phoneCap.id}/resolve`, { decision: "accept" });
    check("other company cannot resolve → 404", r.status === 404, r.status);
    r = await repA.req("POST", `/api/contractor-onboarding/captures/${phoneCap.id}/resolve`, { decision: "accept" });
    check("manager cannot resolve → 403", r.status === 403, r.status);
    r = await adminA.req("POST", `/api/contractor-onboarding/captures/${phoneCap.id}/resolve`, { decision: "accept" });
    check("admin accepts → record updated", r.status === 200 && (await pool.query(`SELECT phone FROM workers WHERE id=$1`, [c1.workerId])).rows[0].phone === "(555) 555-0199", r.body);
    r = await adminA.req("POST", `/api/contractor-onboarding/captures/${phoneCap.id}/resolve`, { decision: "reject" });
    check("second decision → 409", r.status === 409, r.status);
    r = await adminA.req("GET", `/api/contractor-onboarding/${c1.onboardingId}/assessment`);
    check("conflict finding cleared", !r.body.findings.some((f: any) => f.code.startsWith("field_conflict_")), r.body.findings);

    console.log("\n— privacy —");
    const log = server.output();
    check("server log has no emails, phone numbers, field values or the SSN", !log.includes(email) && !log.includes("555-0199") && !log.includes("9 Oak") && !log.includes(FAKE_SSN));
    check("no Documenso request went anywhere but the stand-in", standIn.calls.every((c) => c.path.startsWith("/template") || c.path.startsWith("/envelope")));
  } finally {
    if (server) await server.stop();
    await standIn.close();
    const workers = (await pool.query(`SELECT id FROM workers WHERE company_id = ANY($1)`, [companyIds])).rows.map((x: any) => x.id);
    const moreUsers = (await pool.query(`SELECT id FROM users WHERE worker_id = ANY($1) OR company_id = ANY($2)`, [workers, companyIds])).rows.map((x: any) => x.id);
    const allUsers = [...new Set([...userIds, ...moreUsers])];
    await pool.query(`DELETE FROM session WHERE sess->>'userId' = ANY($1)`, [allUsers]).catch(() => {});
    await pool.query(`DELETE FROM contractor_onboarding_esign_events`).catch(() => {});
    await pool.query(`DELETE FROM contractor_onboarding_field_captures WHERE company_id = ANY($1)`, [companyIds]).catch(() => {});
    await pool.query(`DELETE FROM private_document_access_log WHERE company_id = ANY($1)`, [companyIds]).catch(() => {});
    await pool.query(`DELETE FROM private_personnel_documents WHERE company_id = ANY($1)`, [companyIds]).catch(() => {});
    await pool.query(`DELETE FROM worker_onboarding_documents WHERE company_id = ANY($1)`, [companyIds]);
    await pool.query(`DELETE FROM documenso_signature_requests WHERE company_id = ANY($1)`, [companyIds]);
    await pool.query(`DELETE FROM contractor_onboarding_esign_templates WHERE company_id = ANY($1)`, [companyIds]).catch(() => {});
    await pool.query(`DELETE FROM onboarding_audit_log WHERE company_id = ANY($1)`, [companyIds]);
    await pool.query(`DELETE FROM onboarding_steps WHERE company_id = ANY($1)`, [companyIds]);
    await pool.query(`DELETE FROM worker_onboarding WHERE company_id = ANY($1)`, [companyIds]);
    await pool.query(`DELETE FROM password_setup_tokens WHERE company_id = ANY($1)`, [companyIds]).catch(() => {});
    await pool.query(`DELETE FROM company_user_access WHERE company_id = ANY($1)`, [companyIds]).catch(() => {});
    await pool.query(`DELETE FROM authorization_audit_log WHERE company_id = ANY($1) OR actor_user_id = ANY($2)`, [companyIds, allUsers]).catch(() => {});
    await pool.query(`DELETE FROM employee_number_counters WHERE company_id = ANY($1)`, [companyIds]);
    if (allUsers.length) await cascadeDelete(pool, "users", allUsers);
    if (workers.length) await cascadeDelete(pool, "workers", workers);
    await pool.query(`DELETE FROM tenant_companies WHERE company_id = ANY($1)`, [companyIds]);
    if (companyIds.length) await cascadeDelete(pool, "companies", companyIds);
    if (tenantIds.length) await cascadeDelete(pool, "tenants", tenantIds);
    const residue = [
      ...await verifyZeroResidue(pool, "companies", companyIds), ...await verifyZeroResidue(pool, "users", allUsers),
      ...await verifyZeroResidue(pool, "workers", workers), ...await verifyZeroResidue(pool, "tenants", tenantIds),
    ];
    fs.rmSync(dir, { recursive: true, force: true });
    check("zero fixture residue", residue.length === 0 && !fs.existsSync(dir), residue);
    await pool.end();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
