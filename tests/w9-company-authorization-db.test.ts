/**
 * W-9 company selection and authorization repair — persona regression test.
 * Real server + DISPOSABLE database + local Documenso STAND-IN. SMTP/Twilio/AI
 * keys are removed, so nothing can leave the machine.
 *
 * Root cause covered: the onboarding company list (GET
 * /api/contractor-onboarding/companies) left platform administrators out
 * entirely ("doesn't administer any company yet"), and every follow-up
 * onboarding route pinned the actor to their HOME company, so records in a
 * company reached through a grant (or as a platform administrator) answered
 * 404. Private documents (signed W-9 / agreement / ID) were readable only by the
 * literal roles "admin" and "manager", shutting out owners and HR admins.
 *
 * Personas: platform administrator, company owner, company administrator (home
 * + grant), delegated HR administrator (home role and grant), contractor with an
 * existing relationship, contractor receiving an invitation, user without
 * company access, cross-tenant attacker, demo company administrator.
 *
 *   TEST_DATABASE_URL=<disposable db with 0041+> npx tsx tests/w9-company-authorization-db.test.ts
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
const FAKE_SSN = "987-65-4321";
const TEMPLATE_FIELDS: Record<string, any[]> = {
  "202": [
    { id: 501, type: "TEXT", fieldMeta: { label: "paylink.requester" } },
    { id: 502, type: "TEXT", fieldMeta: { label: "paylink.tin" } },
  ],
  "101": [{ id: 601, type: "TEXT", fieldMeta: { label: "paylink.company_name" } }],
};

type Doc = { id: string; status: string; templateId: number | null; recipients: any[]; fields: any[]; pdf: Buffer | null; body: any };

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
  if (!url) { console.log("TEST_DATABASE_URL not set — skipping W-9 company authorization DB tests (0 run)."); return; }
  for (const p of FORBIDDEN) if (p.test(url)) throw new Error("TEST_DATABASE_URL looks like staging/production. Refusing.");
  if (process.env.DATABASE_URL && process.env.DATABASE_URL === url) throw new Error("TEST_DATABASE_URL equals DATABASE_URL. Refusing.");
  const pool = new Pool({ connectionString: url, max: 4 });
  const dbName = (await pool.query("SELECT current_database() n")).rows[0].n as string;
  if (FORBIDDEN.some((p) => p.test(dbName))) throw new Error("protected database name");
  for (const m of ["0042_contractor_onboarding_esign", "0043_private_personnel_documents", "0044_contractor_onboarding_esign_events", "0048_contractor_full_onboarding"]) {
    const sqlText = fs.readFileSync(path.join(process.cwd(), `migrations/${m}.sql`), "utf8").replace(/^\\set .*$/m, "");
    await pool.query(sqlText);
  }

  const standIn = await startStandIn();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w9-authz-test-"));
  for (const k of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "OPENAI_API_KEY", "XAI_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS", "SENDGRID_API_KEY", "RESEND_API_KEY",
                   "MYPAYLINK_DOCUMENSO_BASE_URL", "DOCUMENSO_BASE_URL", "DOCUMENSO_API_KEY", "MYPAYLINK_DOCUMENSO_WEBHOOK_SECRET", "APP_BASE_URL"]) delete process.env[k];
  Object.assign(process.env, {
    DOCUMENSO_URL: standIn.url, MYPAYLINK_DOCUMENSO_API_KEY: "standin-key", DOCUMENSO_WEBHOOK_SECRET: `whsec-${crypto.randomBytes(8).toString("hex")}`,
    CONTRACTOR_ONBOARDING_ESIGN_ENABLED: "true",
    PRIVATE_DOCUMENT_ENCRYPTION_KEY: crypto.randomBytes(32).toString("base64"), PRIVATE_DOCUMENT_DIR: dir,
  });

  const sfx = crypto.randomBytes(3).toString("hex");
  const companyIds: string[] = [], userIds: string[] = [], tenantIds: string[] = [];
  const pw = `Pw-${sfx}-w9`; const pwHash = await bcrypt.hash(pw, 10);
  const co: Record<string, string> = {}; const U: Record<string, string> = {}; const UID: Record<string, string> = {};
  let server: Awaited<ReturnType<typeof startTestServer>> | undefined;
  const mkCompany = async (key: string, opts: { demo?: boolean; status?: string } = {}) => {
    const c = crypto.randomUUID(); co[key] = c; companyIds.push(c);
    await pool.query(`INSERT INTO companies (id, name, legal_name, address, city, state, zip, subscription_status, is_demo) VALUES ($1,$2,$3,'1 Main St','Springfield','IL','62701',$4,$5)`,
      [c, `ZZ W9 ${key} ${sfx}`, `ZZ W9 ${key} LLC ${sfx}`, opts.status ?? "active", !!opts.demo]);
    const t = (await pool.query(`INSERT INTO tenants (name, slug, status) VALUES ($1,$1,'active') RETURNING id`, [`zz-w9-${key.toLowerCase()}-${sfx}`])).rows[0].id;
    tenantIds.push(t);
    await pool.query(`INSERT INTO tenant_companies (tenant_id, company_id, is_primary) VALUES ($1,$2,true)`, [t, c]);
  };
  const mkUser = async (key: string, role: string, company: string | null, workerId: string | null = null) => {
    const u = crypto.randomUUID(); U[key] = `zz_w9_${key}_${sfx}`; UID[key] = u; userIds.push(u);
    await pool.query(`INSERT INTO users (id, username, password, role, company_id, worker_id, is_active, email, first_name, last_name) VALUES ($1,$2,$3,$4,$5,$6,true,$7,$8,'Rep')`,
      [u, U[key], pwHash, role, company, workerId, `${key.toLowerCase()}-${sfx}@example.test`, key]);
  };
  const grant = (user: string, company: string, role: string) =>
    pool.query(`INSERT INTO company_user_access (user_id, company_id, role, is_active) VALUES ($1,$2,$3,true)`, [UID[user], co[company], role]);
  const login = async (key: string) => {
    const d = new Device(server!.baseUrl);
    const r = await d.req("POST", "/api/auth/login", { username: U[key], password: pw });
    if (r.status !== 200) throw new Error(`login ${key} ${r.status}`);
    await d.req("GET", "/api/auth/me"); return d;
  };
  const ids = (r: { body: any }) => (Array.isArray(r.body) ? r.body.map((c: any) => c.id) : []);
  const same = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
  const templateUses = () => standIn.calls.filter((c) => c.method === "POST" && c.path === "/template/use");
  const person = (tag: string) => ({ firstName: "Wren", lastName: `${tag}${sfx}`, email: `${tag.toLowerCase()}-${sfx}@example.test`, phone: "555 555 0142", contractorKind: "invoice" });
  const basisOf = async (onboardingId: string) =>
    (await pool.query(`SELECT after_json FROM onboarding_audit_log WHERE onboarding_id=$1 AND event_type='company_access_authorized'`, [onboardingId])).rows.map((r: any) => r.after_json);

  try {
    await mkCompany("A"); await mkCompany("B"); await mkCompany("C"); await mkCompany("T2");
    await mkCompany("DEMO", { demo: true }); await mkCompany("GONE", { status: "cancelled" });
    await mkUser("platform", "platform_super_admin", null);
    await mkUser("psupport", "platform_support", null);
    await mkUser("ownerA", "owner", co.A);
    await mkUser("adminA", "admin", co.A); await grant("adminA", "C", "admin");
    await mkUser("hrB", "tenant_hr_admin", co.B);
    await mkUser("tadminC", "tenant_admin", co.C); await grant("tadminC", "B", "tenant_hr_admin");
    await mkUser("employeeA", "employee", co.A);
    await mkUser("mgrA", "manager", co.A);
    await mkUser("demoAdmin", "admin", co.DEMO);
    await mkUser("adminT2", "admin", co.T2);
    server = await startTestServer(url);
    const S: Record<string, Device> = {};
    for (const k of ["platform", "psupport", "ownerA", "adminA", "hrB", "tadminC", "employeeA", "mgrA", "demoAdmin", "adminT2"]) S[k] = await login(k);

    console.log("\n— templates (company admins configure their own companies) —");
    for (const [who, c] of [["adminA", "A"], ["hrB", "B"]] as const) {
      let r = await S[who].req("PUT", "/api/contractor-onboarding/esign-templates/w9", { templateId: "202", templateRecipientId: "7", enabled: true });
      check(`${who}: W-9 template saved for ${c}`, r.status === 200, r.body);
      r = await S[who].req("PUT", "/api/contractor-onboarding/esign-templates/contractor_agreement", { templateId: "101", templateRecipientId: "2", countersignerRecipientId: "1", enabled: true });
      check(`${who}: agreement template saved for ${c}`, r.status === 200, r.body);
    }
    let r = await S.adminA.req("PUT", `/api/contractor-onboarding/esign-templates/w9?companyId=${co.B}`, { templateId: "999", enabled: true });
    // The global tenant guard answers 403 first for a company the user has no membership in at all; the scope check answers 404.
    check("adminA cannot change company B's templates (?companyId outside set → refused)", r.status === 403 || r.status === 404, r.status);

    console.log("\n— eligible companies (dropdown) —");
    r = await S.platform.req("GET", "/api/contractor-onboarding/companies");
    const pIds = ids(r);
    check("platform administrator: active companies listed (was empty)", r.status === 200 && ["A", "B", "C", "T2"].every((k) => pIds.includes(co[k])), r.body);
    check("platform administrator: demo and cancelled companies left out", !pIds.includes(co.DEMO) && !pIds.includes(co.GONE));
    r = await S.psupport.req("GET", "/api/contractor-onboarding/companies");
    check("platform_support (no admin alias) → 403", r.status === 403, r.status);
    r = await S.ownerA.req("GET", "/api/contractor-onboarding/companies");
    check("company owner: exactly their company (single → auto-selected in the UI)", r.status === 200 && same(ids(r), [co.A]), r.body);
    r = await S.adminA.req("GET", "/api/contractor-onboarding/companies");
    check("company administrator: home + admin-granted company", r.status === 200 && same(ids(r), [co.A, co.C]), r.body);
    r = await S.hrB.req("GET", "/api/contractor-onboarding/companies");
    check("delegated HR admin (home role tenant_hr_admin): their company", r.status === 200 && same(ids(r), [co.B]), r.body);
    r = await S.tadminC.req("GET", "/api/contractor-onboarding/companies");
    check("delegated HR admin by grant (tenant_hr_admin on B): home C + B", r.status === 200 && same(ids(r), [co.B, co.C]), r.body);
    r = await S.employeeA.req("GET", "/api/contractor-onboarding/companies");
    check("user without company admin access (employee) → 403", r.status === 403, r.status);
    r = await S.mgrA.req("GET", "/api/contractor-onboarding/companies");
    check("manager (no admin) → 403", r.status === 403, r.status);
    r = await S.demoAdmin.req("GET", "/api/contractor-onboarding/companies");
    check("demo company administrator: nothing to onboard into (demo never sends real W-9s)", r.status === 200 && ids(r).length === 0, r.body);
    r = await S.adminT2.req("GET", "/api/contractor-onboarding/companies");
    check("other tenant's admin: only their own company", r.status === 200 && same(ids(r), [co.T2]), r.body);

    // Everyone else in this suite who sends an agreement holds signing authority where they do so.
    for (const [who, c] of [["ownerA", "A"], ["adminA", "C"]] as const) await pool.query(`INSERT INTO company_signing_authority (company_id, user_id, granted_by_user_id, grant_reason) VALUES ($1,$2,$2,'test seed')`, [co[c], UID[who]]);

    console.log("\n— platform administrator creates a W-9 request in company B —");
    const pc = person("Plat");
    const usesBefore = templateUses().length;
    r = await S.platform.req("POST", "/api/contractor-onboarding/full", { ...pc, companyId: co.B });
    // Readiness first: a platform account without signing authority for B cannot sign the agreement for B,
    // so nothing is created (no contractor whose agreement can never go out).
    check("platform account without signing authority for B → 409 documents_not_ready (countersigner), clear message",
      r.status === 409 && r.body.code === "documents_not_ready" && r.body.documents?.contractor_agreement?.code === "countersigner_not_configured"
      && /company owner must give signing authority/.test(r.body.documents.contractor_agreement.message) && r.body.documents?.w9?.ready === true, r.body);
    check("…no contractor created and nothing sent", (await pool.query(`SELECT count(*)::int n FROM workers WHERE lower(email)=$1`, [pc.email])).rows[0].n === 0
      && templateUses().length === usesBefore);
    await grant("platform", "B", "admin");
    r = await S.platform.req("POST", "/api/contractor-onboarding/full", { ...pc, companyId: co.B });
    check("an admin grant for B is still not signing authority → 409", r.status === 409 && r.body.documents?.contractor_agreement?.code === "countersigner_not_configured", r.body);
    await pool.query(`INSERT INTO company_signing_authority (company_id, user_id, granted_by_user_id, grant_reason) VALUES ($1,$2,$2,'test seed')`, [co.B, UID.platform]);
    r = await S.platform.req("POST", "/api/contractor-onboarding/full", { ...pc, companyId: co.B });
    check("201: with signing authority for B, contractor created in B", r.status === 201 && r.body.companyId === co.B, r.body);
    const onbP = r.body?.onboardingId as string;
    check("W-9 sent", r.body?.documents?.w9?.outcome === "sent", r.body?.documents);
    check("agreement sent, the platform administrator signs first for B", r.body?.documents?.contractor_agreement?.outcome === "sent"
      && templateUses().at(-1)!.body.recipients[0].email === `platform-${sfx}@example.test` && templateUses().at(-1)!.body.recipients[0].signingOrder === 1, r.body?.documents);
    const w9P = templateUses().filter((c) => c.body?.templateId === 202).at(-1)!;
    check("W-9 goes to the contractor only, requester = company B, TIN never prefilled",
      w9P.body.templateId === 202 && w9P.body.recipients.length === 1 && w9P.body.recipients[0].email === pc.email
      && JSON.stringify(w9P.body.prefillFields).includes(`ZZ W9 B LLC ${sfx}`) && !JSON.stringify(w9P.body).includes("502"), w9P.body);
    const wP = (await pool.query(`SELECT company_id FROM workers WHERE lower(email)=$1`, [pc.email])).rows;
    check("worker row belongs to company B only", wP.length === 1 && wP[0].company_id === co.B, wP);
    let audit = await basisOf(onbP);
    // It now acts through its admin grant for B; the grant is withdrawn again below for the private-documents check.
    await pool.query(`UPDATE company_user_access SET is_active = false WHERE user_id = $1 AND company_id = $2`, [UID.platform, co.B]);
    check("audit: company_access_authorized basis=company_grant, no personal data", audit.length === 1 && /"basis":"company_grant"/.test(audit[0]) && !audit[0].includes("@") && !audit[0].includes("Wren"), audit);
    r = await S.platform.req("GET", "/api/contractor-onboarding");
    check("platform list with no company chosen → empty (never 'all companies')", r.status === 200 && Array.isArray(r.body) && r.body.length === 0, r.body);
    r = await S.platform.req("GET", `/api/contractor-onboarding?companyId=${co.B}`);
    check("platform list for B shows the record", r.status === 200 && r.body.some((x: any) => x.onboardingId === onbP), r.body);
    r = await S.platform.req("GET", `/api/contractor-onboarding/${onbP}/assessment`);
    check("platform can open the record's assessment (was 404)", r.status === 200, r.status);
    r = await S.platform.req("POST", `/api/contractor-onboarding/${onbP}/esign/w9`);
    check("platform re-send W-9 → already sent, no duplicate", (r.status === 202 || r.status === 200) && r.body.outcome === "already_sent", r.body);
    r = await S.platform.req("GET", `/api/contractor-onboarding/${onbP}/private-documents`);
    check("platform account WITHOUT a company grant cannot open private tax/ID documents → 404", r.status === 404, r.status);
    r = await S.platform.req("POST", "/api/contractor-onboarding/full", { ...person("PlatDemo"), companyId: co.DEMO });
    check("platform cannot onboard into a demo company → 404 company_not_allowed", r.status === 404 && r.body.code === "company_not_allowed", r.body);

    console.log("\n— the record reaches company B's personnel —");
    r = await S.hrB.req("GET", "/api/contractor-onboarding");
    check("HR admin of B sees the platform-created onboarding by default", r.status === 200 && r.body.some((x: any) => x.onboardingId === onbP), r.body);
    r = await S.hrB.req("GET", `/api/contractor-onboarding/${onbP}/private-documents`);
    check("HR admin (tenant_hr_admin) can list private documents (was 404: literal admin/manager only)", r.status === 200 && Array.isArray(r.body.documents), r.body);
    r = await S.tadminC.req("GET", `/api/contractor-onboarding?companyId=${co.B}`);
    check("HR admin by grant sees B's onboardings with ?companyId=B", r.status === 200 && r.body.some((x: any) => x.onboardingId === onbP), r.body);
    r = await S.tadminC.req("GET", `/api/contractor-onboarding/${onbP}/private-documents`);
    check("HR-admin grant holder can list B's private documents", r.status === 200, r.status);
    r = await S.adminA.req("GET", `/api/contractor-onboarding/${onbP}/assessment`);
    check("company A's admin cannot open B's record → 404", r.status === 404, r.status);

    console.log("\n— company owner creates in their only company —");
    const oc = person("Own");
    r = await S.ownerA.req("POST", "/api/contractor-onboarding/full", { ...oc, companyId: co.A });
    check("201 with W-9 and agreement sent", r.status === 201 && r.body.documents.w9.outcome === "sent" && r.body.documents.contractor_agreement.outcome === "sent", r.body);
    const onbO = r.body.onboardingId as string, workerO = r.body.workerId as string;
    const agr = templateUses().at(-1)!;
    check("owner countersigns first, contractor second", agr.body.recipients[0].email === `ownera-${sfx}@example.test` && agr.body.recipients[1].email === oc.email, agr.body.recipients);
    audit = await basisOf(onbO);
    check("audit basis=home_admin", audit.length === 1 && /"basis":"home_admin"/.test(audit[0]), audit);
    check("contractor receiving an invitation: invitation attempted and reported (SMTP absent here)", r.body.invite && typeof r.body.invite.outcome === "string", r.body.invite);

    console.log("\n— company administrator works in a granted company —");
    const ac = person("Grant");
    // Company C's own templates (readiness is checked before anything is created).
    r = await S.adminA.req("PUT", `/api/contractor-onboarding/esign-templates/w9?companyId=${co.C}`, { templateId: "202", templateRecipientId: "7", enabled: true });
    check("grant holder sets up C's W-9 template", r.status === 200, r.body);
    r = await S.adminA.req("PUT", `/api/contractor-onboarding/esign-templates/contractor_agreement?companyId=${co.C}`, { templateId: "101", templateRecipientId: "2", countersignerRecipientId: "1", enabled: true });
    check("grant holder sets up C's agreement template", r.status === 200, r.body);
    r = await S.adminA.req("POST", "/api/contractor-onboarding/full", { ...ac, companyId: co.C });
    check("201 in company C", r.status === 201 && r.body.companyId === co.C, r.body);
    const onbC = r.body.onboardingId as string;
    check("audit basis=company_grant", /"basis":"company_grant"/.test((await basisOf(onbC))[0] ?? ""));
    r = await S.adminA.req("GET", `/api/contractor-onboarding/${onbC}/assessment`);
    check("grant holder can open the granted company's record (was 404: home company only)", r.status === 200, r.status);
    r = await S.adminA.req("GET", `/api/contractor-onboarding?companyId=${co.C}`);
    check("grant holder lists company C with ?companyId=C", r.status === 200 && r.body.some((x: any) => x.onboardingId === onbC), r.body);
    r = await S.adminA.req("GET", `/api/contractor-onboarding/review-queue?companyId=${co.C}`);
    check("…and C's review queue", r.status === 200 && Array.isArray(r.body), r.status);
    r = await S.adminA.req("GET", `/api/contractor-onboarding/esign-templates?companyId=${co.C}`);
    check("…and C's e-sign settings", r.status === 200, r.status);
    r = await S.adminA.req("GET", `/api/contractor-onboarding?companyId=${co.B}`);
    check("?companyId of a company outside the set → refused (403/404)", r.status === 403 || r.status === 404, r.status);
    await grant("adminA", "B", "employee");
    r = await S.adminA.req("GET", `/api/contractor-onboarding?companyId=${co.B}`);
    check("an employee-only grant passes the global guard but not the onboarding scope → 404", r.status === 404, r.status);
    r = await S.adminA.req("POST", "/api/contractor-onboarding/full", { ...person("EmpGrant"), companyId: co.B });
    check("…and cannot create in B → 404 company_not_allowed", r.status === 404 && r.body.code === "company_not_allowed", r.body);
    r = await S.adminA.req("GET", "/api/contractor-onboarding");
    check("default list stays the home company A", r.status === 200 && r.body.some((x: any) => x.onboardingId === onbO) && !r.body.some((x: any) => x.onboardingId === onbC), r.body?.length);

    console.log("\n— contractor self-service (no administrative access) —");
    await mkUser("contractorA", "contractor", co.A, workerO);
    const ctr = await login("contractorA");
    r = await ctr.req("GET", "/api/contractor-onboarding/companies");
    check("contractor cannot use admin routes → 403", r.status === 403, r.status);
    r = await ctr.req("GET", "/api/my-onboarding");
    check("contractor sees their own onboarding", r.status === 200 && r.body.onboardingId === onbO, r.body);
    r = await ctr.req("POST", "/api/my-onboarding/esign/w9");
    check("contractor can start/continue their W-9 without admin rights (already sent → no duplicate)", r.status === 202 && r.body.outcome === "already_sent", r.body);
    r = await ctr.req("GET", `/api/contractor-onboarding/${onbO}/assessment`);
    check("contractor cannot read the admin assessment → 403", r.status === 403, r.status);

    console.log("\n— user without company access / cross-tenant —");
    r = await S.employeeA.req("GET", "/api/contractor-onboarding");
    check("employee → 403 on the onboarding list", r.status === 403, r.status);
    r = await S.employeeA.req("POST", "/api/contractor-onboarding/full", { ...person("Emp"), companyId: co.A });
    check("employee cannot create → 403", r.status === 403, r.status);
    r = await S.adminT2.req("GET", `/api/contractor-onboarding?companyId=${co.A}`);
    check("other tenant: ?companyId=A → refused (403/404)", r.status === 403 || r.status === 404, r.status);
    for (const [label, m, p] of [["assessment", "GET", `/api/contractor-onboarding/${onbO}/assessment`], ["re-send W-9", "POST", `/api/contractor-onboarding/${onbO}/esign/w9`],
      ["invite", "POST", `/api/contractor-onboarding/${onbO}/invite`], ["private documents", "GET", `/api/contractor-onboarding/${onbO}/private-documents`],
      ["captured values", "GET", `/api/contractor-onboarding/${onbO}/captures`], ["review", "POST", `/api/contractor-onboarding/${onbO}/review`]] as const) {
      r = await S.adminT2.req(m, p, m === "POST" ? { decision: "request_changes", note: "x" } : undefined);
      check(`other tenant: ${label} on A's record → 404`, r.status === 404, { status: r.status, body: r.body });
    }
    const before = templateUses().length;
    r = await S.adminT2.req("POST", "/api/contractor-onboarding/full", { ...person("Xt"), companyId: co.A });
    check("other tenant cannot create in A → refused, nothing sent", (r.status === 403 || r.status === 404) && templateUses().length === before, r.body);
    check("…no worker created", (await pool.query(`SELECT count(*)::int n FROM workers WHERE lower(email)=$1`, [`xt-${sfx}@example.test`])).rows[0].n === 0);

    console.log("\n— demo company administrator —");
    r = await S.demoAdmin.req("POST", "/api/contractor-onboarding/full", { ...person("Demo"), companyId: co.DEMO });
    check("demo admin cannot create a W-9 request in the demo company → 404, nothing sent", r.status === 404 && r.body.code === "company_not_allowed", r.body);
    check("…no worker in the demo company", (await pool.query(`SELECT count(*)::int n FROM workers WHERE company_id=$1`, [co.DEMO])).rows[0].n === 0);

    console.log("\n— privacy —");
    const log = server.output();
    check("server log has no contractor emails, phone numbers or tax numbers",
      ![pc.email, oc.email, ac.email].some((e) => log.includes(e)) && !log.includes("555-0142") && !log.includes(FAKE_SSN));
    const auditAll = JSON.stringify((await pool.query(`SELECT after_json FROM onboarding_audit_log WHERE company_id = ANY($1)`, [companyIds])).rows);
    check("audit trail holds no emails or names", !auditAll.includes("@example.test") && !auditAll.includes("Wren"));
    r = await S.platform.req("GET", `/api/contractor-onboarding?companyId=${co.B}`);
    check("list API returns no tax identification fields", !/ssn|\btin\b|tax_id|taxId/i.test(JSON.stringify(r.body)));
  } finally {
    if (server) await server.stop();
    await standIn.close();
    const workers = (await pool.query(`SELECT id FROM workers WHERE company_id = ANY($1)`, [companyIds])).rows.map((x: any) => x.id);
    const moreUsers = (await pool.query(`SELECT id FROM users WHERE worker_id = ANY($1) OR company_id = ANY($2)`, [workers, companyIds])).rows.map((x: any) => x.id);
    const allUsers = [...new Set([...userIds, ...moreUsers])];
    await pool.query(`DELETE FROM session WHERE sess->>'userId' = ANY($1)`, [allUsers]).catch(() => {});
    await pool.query(`DELETE FROM notifications WHERE company_id = ANY($1)`, [companyIds]).catch(() => {});
    await pool.query(`DELETE FROM account_invites WHERE company_id = ANY($1)`, [companyIds]).catch(() => {});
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
    await pool.query(`DELETE FROM company_user_access WHERE company_id = ANY($1) OR user_id = ANY($2)`, [companyIds, allUsers]).catch(() => {});
    await pool.query(`DELETE FROM authorization_audit_log WHERE company_id = ANY($1) OR actor_user_id = ANY($2)`, [companyIds, allUsers]).catch(() => {});
    await pool.query(`DELETE FROM employee_number_counters WHERE company_id = ANY($1)`, [companyIds]).catch(() => {});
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
