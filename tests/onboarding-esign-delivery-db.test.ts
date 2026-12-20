/**
 * Contractor onboarding — automatic W-9 + agreement DELIVERY repair.
 * Real server (in-process) + DISPOSABLE database + local Documenso STAND-IN.
 * SMTP/Twilio/AI keys are removed; every Documenso request is captured.
 *
 * Root cause covered: full onboarding created the contractor and reported the
 * documents only in a toast, even when they could never be sent (switch off,
 * no template, a creator who cannot countersign); a send whose answer was lost
 * could be repeated; /template/use's numeric id was stored where every later
 * lookup needs the envelope id; and onboarding webhooks sent to the main
 * Documenso endpoint were stored there and never completed anything.
 *
 * Covers:
 *   - readiness BEFORE creation: switch off / no template / creator can't countersign → 409, nothing created
 *   - template checked in Documenso when enabled: missing, parallel order, wrong order, unknown slot
 *   - envelope id stored (not the legacy numeric id); our externalId on every send
 *   - permanent per-document delivery states: awaiting company → awaiting contractor → completed; failed + code
 *   - a failed send keeps the contractor; "Send again" works without a second contractor
 *   - main /api/webhooks/documenso forwards onboarding events without storing the payload
 *   - periodic sweep completes a signed agreement without any webhook
 *   - approval (activation) refused until both documents are completed
 *   - tenant isolation of status/readiness/send; no emails, tokens or TINs in logs or audit
 *
 *   TEST_DATABASE_URL=<disposable db with 0041> npx tsx tests/onboarding-esign-delivery-db.test.ts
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
const FAKE_TIN = "987-65-4321";

/** Template setups the stand-in knows. 101 agreement (company 1 → contractor 2), 202 W-9 (contractor 7). */
const SETUPS: Record<string, any> = {
  "101": { templateMeta: { signingOrder: "SEQUENTIAL" }, recipients: [{ id: 1, role: "SIGNER", signingOrder: 1 }, { id: 2, role: "SIGNER", signingOrder: 2 }],
           fields: [{ id: 601, type: "TEXT", fieldMeta: { label: "paylink.company_name" } }] },
  "202": { templateMeta: { signingOrder: "PARALLEL" }, recipients: [{ id: 7, role: "SIGNER", signingOrder: 1 }],
           fields: [{ id: 501, type: "TEXT", fieldMeta: { label: "paylink.requester" } }, { id: 502, type: "TEXT", fieldMeta: { label: "paylink.tin" } }] },
  "303": { templateMeta: { signingOrder: "PARALLEL" }, recipients: [{ id: 1, role: "SIGNER", signingOrder: 1 }, { id: 2, role: "SIGNER", signingOrder: 2 }], fields: [] },
  "305": { templateMeta: { signingOrder: "SEQUENTIAL" }, recipients: [{ id: 1, role: "SIGNER", signingOrder: 2 }, { id: 2, role: "SIGNER", signingOrder: 1 }], fields: [] },
};

type Doc = { envelopeId: string; legacyId: number; status: string; templateId: number; externalId: string | null; recipients: any[]; pdf: Buffer | null; createdAt: string };
function startStandIn() {
  return new Promise<{ url: string; docs: Map<string, Doc>; calls: { method: string; path: string; body: any }[]; rejectTemplate: Set<number>; close(): Promise<void> }>((resolve) => {
    const docs = new Map<string, Doc>(); const calls: { method: string; path: string; body: any }[] = []; const rejectTemplate = new Set<number>(); let n = 0;
    const server = http.createServer((req, res) => {
      let raw = ""; req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const p = (req.url || "").replace(/^\/api\/v2/, "");
        let body: any; try { body = raw ? JSON.parse(raw) : undefined; } catch { body = raw; }
        calls.push({ method: req.method!, path: p, body });
        const send = (s: number, j: unknown, type = "application/json") => { res.writeHead(s, { "content-type": type }); res.end(type === "application/json" ? JSON.stringify(j) : j as Buffer); };
        let m = /^\/template\/([A-Za-z0-9_-]+)$/.exec(p);
        if (req.method === "GET" && m) return SETUPS[m[1]] ? send(200, { id: Number(m[1]), title: `T${m[1]}`, ...SETUPS[m[1]] }) : send(404, { message: "no template" });
        if (req.method === "POST" && p === "/template/use") {
          if (rejectTemplate.has(body.templateId)) return send(400, { message: `bad recipient ${body.recipients?.[0]?.email}` });
          const legacyId = 7000 + (++n); const envelopeId = `envelope_${crypto.randomBytes(4).toString("hex")}`;
          const d: Doc = { envelopeId, legacyId, status: "PENDING", templateId: body.templateId, externalId: body.externalId ?? null, pdf: null, createdAt: new Date().toISOString(),
            recipients: body.recipients.map((r: any, i: number) => ({ id: 900 + i, email: r.email, name: r.name, signingOrder: r.signingOrder ?? null, token: `tok${n}x${i}`, signingStatus: "NOT_SIGNED" })) };
          docs.set(envelopeId, d);
          // Like Documenso: the legacy numeric id AND the envelope id.
          return send(200, { id: legacyId, envelopeId, externalId: d.externalId, status: d.status, recipients: d.recipients });
        }
        if (req.method === "GET" && p.startsWith("/document?")) {
          const q = new URLSearchParams(p.slice("/document?".length));
          const data = [...docs.values()].filter((d) => String(d.templateId) === q.get("templateId")).reverse()
            .map((d) => ({ id: d.legacyId, envelopeId: d.envelopeId, externalId: d.externalId, templateId: d.templateId, createdAt: d.createdAt }));
          return send(200, { data, count: data.length, currentPage: 1, perPage: 50, totalPages: 1 });
        }
        m = /^\/envelope\/item\/item_([^/]+)\/download$/.exec(p);
        if (req.method === "GET" && m && docs.has(m[1])) { const d = docs.get(m[1])!; return d.pdf ? send(200, d.pdf, "application/pdf") : send(404, { message: "no file" }); }
        m = /^\/envelope\/([^/]+)$/.exec(p);
        if (req.method === "GET" && m) {
          const d = docs.get(m[1]);
          // Only the envelope id works here (a numeric legacy id is a 404, as in Documenso v2).
          if (!d) return send(404, { message: "envelope not found" });
          return send(200, { id: d.envelopeId, status: d.status, templateId: d.templateId, recipients: d.recipients, fields: [], envelopeItems: [{ id: `item_${d.envelopeId}` }] });
        }
        return send(404, { message: "not found" });
      });
    });
    server.listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${(server.address() as any).port}`, docs, calls, rejectTemplate, close: () => new Promise((r) => server.close(() => r())) }));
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
  if (!url) { console.log("TEST_DATABASE_URL not set — skipping onboarding e-sign delivery DB tests (0 run)."); return; }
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "esign-delivery-test-"));
  const SECRET = `whsec-${crypto.randomBytes(8).toString("hex")}`;
  for (const k of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "OPENAI_API_KEY", "XAI_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS", "SENDGRID_API_KEY", "RESEND_API_KEY",
                   "MYPAYLINK_DOCUMENSO_BASE_URL", "DOCUMENSO_BASE_URL", "DOCUMENSO_API_KEY", "MYPAYLINK_DOCUMENSO_WEBHOOK_SECRET", "APP_BASE_URL", "CONTRACTOR_ONBOARDING_ESIGN_ENABLED"]) delete process.env[k];
  Object.assign(process.env, {
    DOCUMENSO_URL: standIn.url, MYPAYLINK_DOCUMENSO_API_KEY: "standin-key", DOCUMENSO_WEBHOOK_SECRET: SECRET,
    PRIVATE_DOCUMENT_ENCRYPTION_KEY: crypto.randomBytes(32).toString("base64"), PRIVATE_DOCUMENT_DIR: dir,
  });

  const sfx = crypto.randomBytes(3).toString("hex");
  const companyIds: string[] = [], userIds: string[] = [], tenantIds: string[] = [];
  const pw = `Pw-${sfx}-dlv`; const pwHash = await bcrypt.hash(pw, 10);
  const co: Record<string, string> = {}; const U: Record<string, string> = {}; const UID: Record<string, string> = {};
  const emailOf = (key: string) => `${key.toLowerCase()}-${sfx}@example.test`;
  let server: Awaited<ReturnType<typeof startTestServer>> | undefined;
  let serverLogs = "";
  const mkCompany = async (key: string) => {
    const c = crypto.randomUUID(); co[key] = c; companyIds.push(c);
    await pool.query(`INSERT INTO companies (id, name, legal_name, address, city, state, zip, subscription_status) VALUES ($1,$2,$3,'1 Main St','Fresno','CA','93701','active')`,
      [c, `ZZ DLV ${key} ${sfx}`, `ZZ Dlv ${key} Inc ${sfx}`]);
    const t = (await pool.query(`INSERT INTO tenants (name, slug, status) VALUES ($1,$1,'active') RETURNING id`, [`zz-dlv-${key.toLowerCase()}-${sfx}`])).rows[0].id;
    tenantIds.push(t);
    await pool.query(`INSERT INTO tenant_companies (tenant_id, company_id, is_primary) VALUES ($1,$2,true)`, [t, c]);
  };
  const mkUser = async (key: string, role: string, company: string | null) => {
    const u = crypto.randomUUID(); U[key] = `zz_dlv_${key}_${sfx}`; UID[key] = u; userIds.push(u);
    await pool.query(`INSERT INTO users (id, username, password, role, company_id, is_active, email, first_name, last_name) VALUES ($1,$2,$3,$4,$5,true,$6,$7,'Rep')`,
      [u, U[key], pwHash, role, company, emailOf(key), key]);
  };
  const login = async (key: string) => {
    const d = new Device(server!.baseUrl);
    const r = await d.req("POST", "/api/auth/login", { username: U[key], password: pw });
    if (r.status !== 200) throw new Error(`login ${key} ${r.status}`);
    await d.req("GET", "/api/auth/me"); return d;
  };
  const uses = () => standIn.calls.filter((c) => c.method === "POST" && c.path === "/template/use");
  const person = (tag: string) => ({ firstName: tag, lastName: `Dlv${sfx}`, email: `${tag.toLowerCase()}-c-${sfx}@example.test`, phone: "559 555 0101", contractorKind: "invoice" });
  const workersWith = async (email: string) => (await pool.query(`SELECT count(*)::int n FROM workers WHERE lower(email)=$1`, [email])).rows[0].n as number;

  try {
    await mkCompany("A"); await mkCompany("B");
    await mkUser("adminA", "admin", co.A); await mkUser("admin2A", "admin", co.A);
    await mkUser("adminB", "admin", co.B); await mkUser("platform", "platform_super_admin", null);
    // The server is a separate process that reads its settings at start: restart it to change them.
    let adminA!: Device, admin2A!: Device, adminB!: Device, platform!: Device;
    const boot = async () => {
      if (server) { serverLogs += server.output() ?? ""; await server.stop(); }
      server = await startTestServer(url);
      adminA = await login("adminA"); admin2A = await login("admin2A"); adminB = await login("adminB"); platform = await login("platform");
    };
    await boot();
    for (const k of ["adminA", "admin2A"]) await pool.query(`INSERT INTO company_signing_authority (company_id, user_id, granted_by_user_id, grant_reason) VALUES ($1,$2,$2,'test seed')`, [co.A, UID[k]]);
    const state = async (dev: Device, onb: string, kind: string, company = co.A) =>
      (await dev.req("GET", `/api/contractor-onboarding/esign-state?companyId=${company}`)).body?.[onb]?.[kind];

    console.log("\n— 1. switch off (the production state): nothing is created —");
    let r = await adminA.req("GET", `/api/contractor-onboarding/esign-readiness?companyId=${co.A}`);
    check("readiness: not ready, both documents esign_disabled", r.status === 200 && r.body.ready === false && r.body.documents.w9.code === "esign_disabled" && r.body.documents.contractor_agreement.code === "esign_disabled", r.body);
    const p0 = person("Off");
    r = await adminA.req("POST", "/api/contractor-onboarding/full", { ...p0, companyId: co.A });
    check("full onboarding → 409 documents_not_ready (was: 201 + a toast)", r.status === 409 && r.body.code === "documents_not_ready" && r.body.documents?.w9?.code === "esign_disabled", r.body);
    check("…no contractor, no onboarding, nothing sent to Documenso", (await workersWith(p0.email)) === 0 && uses().length === 0);
    process.env.CONTRACTOR_ONBOARDING_ESIGN_ENABLED = "true";
    await boot();
    r = await adminA.req("POST", "/api/contractor-onboarding/full", { ...p0, companyId: co.A });
    check("switch on, no templates → 409 template_not_configured for both", r.status === 409 && r.body.documents?.w9?.code === "template_not_configured" && r.body.documents?.contractor_agreement?.code === "template_not_configured", r.body);

    console.log("\n— 2. templates are checked in Documenso before they can be turned on —");
    const put = (kind: string, b: any, dev = adminA) => dev.req("PUT", `/api/contractor-onboarding/esign-templates/${kind}?companyId=${co.A}`, b);
    r = await put("w9", { templateId: "202", enabled: true });
    check("W-9 without the contractor's recipient ID → 400 recipient_not_configured", r.status === 400, r.body);
    r = await put("w9", { templateId: "999", templateRecipientId: "7", enabled: true });
    check("template not in Documenso → 409 template_unavailable", r.status === 409 && /no template with that ID/.test(r.body?.message), r.body);
    r = await put("contractor_agreement", { templateId: "303", templateRecipientId: "2", countersignerRecipientId: "1", enabled: true });
    check("agreement with parallel signing → 409 (sequential required)", r.status === 409 && /sequential signing/.test(r.body?.message), r.body);
    r = await put("contractor_agreement", { templateId: "305", templateRecipientId: "2", countersignerRecipientId: "1", enabled: true });
    check("agreement where the contractor signs first → 409 (company must come first)", r.status === 409 && /must come before the contractor/.test(r.body?.message), r.body);
    r = await put("contractor_agreement", { templateId: "101", templateRecipientId: "9", countersignerRecipientId: "1", enabled: true });
    check("recipient slot not in the template → 409", r.status === 409 && /does not exist in the Documenso template/.test(r.body?.message), r.body);
    const saved = process.env.DOCUMENSO_URL; delete process.env.DOCUMENSO_URL; await boot();
    r = await put("w9", { templateId: "202", templateRecipientId: "7", enabled: true });
    check("Documenso not configured → cannot turn a template on (cannot verify) → 409", r.status === 409 && /cannot be checked/.test(r.body?.message), r.body);
    process.env.DOCUMENSO_URL = saved; await boot();
    r = await put("w9", { templateId: "202", templateRecipientId: "7", enabled: true });
    check("valid W-9 template turned on", r.status === 200 && r.body.enabled === true, r.body);
    r = await put("contractor_agreement", { templateId: "101", templateRecipientId: "2", enabled: true });
    check("agreement turned on without a company signer (allowed as a mapping)…", r.status === 200, r.body);
    r = await adminA.req("GET", `/api/contractor-onboarding/esign-readiness?companyId=${co.A}`);
    check("…but full onboarding readiness requires the company signer slot", r.body?.ready === false && r.body.documents.contractor_agreement.code === "countersigner_slot_missing" && r.body.documents.w9.ready === true, r.body);
    r = await put("contractor_agreement", { templateId: "101", templateRecipientId: "2", countersignerRecipientId: "1", enabled: true });
    check("agreement with company signer 1 → contractor 2 turned on", r.status === 200 && r.body.countersignerRecipientId === "1", r.body);
    check("no document was created by any of the checks", uses().length === 0);

    console.log("\n— 3. readiness per person and isolation —");
    r = await adminA.req("GET", `/api/contractor-onboarding/esign-readiness?companyId=${co.A}`);
    check("company admin: ready", r.status === 200 && r.body.ready === true, r.body);
    r = await platform.req("GET", `/api/contractor-onboarding/esign-readiness?companyId=${co.A}`);
    check("platform administrator without a grant: agreement not ready (cannot countersign for A)", r.status === 200 && r.body.documents.contractor_agreement.code === "countersigner_not_configured", r.body);
    r = await adminB.req("GET", `/api/contractor-onboarding/esign-readiness?companyId=${co.A}`);
    check("another tenant's admin cannot probe A's readiness (403/404)", r.status === 403 || r.status === 404, r.status);

    console.log("\n— 4. full onboarding: sent, envelope ids stored, permanent statuses —");
    const p1 = person("Alma");
    r = await adminA.req("POST", "/api/contractor-onboarding/full", { ...p1, companyId: co.A });
    check("201, both documents sent", r.status === 201 && r.body.documents.w9.outcome === "sent" && r.body.documents.contractor_agreement.outcome === "sent", r.body);
    const onb1 = r.body.onboardingId as string;
    const reqs1 = (await pool.query(`SELECT r.id, r.document_type, r.status, r.documenso_document_id FROM documenso_signature_requests r JOIN onboarding_steps s ON s.id = r.related_record_id WHERE s.onboarding_id=$1`, [onb1])).rows;
    check("the ENVELOPE id is stored (every later lookup is /envelope/{id}), not the legacy numeric id",
      reqs1.length === 2 && reqs1.every((x: any) => /^envelope_/.test(x.documenso_document_id) && x.status === "sent_for_signature"), reqs1);
    check("each send carries our reference (externalId = request id)", uses().slice(-2).every((c) => reqs1.some((x: any) => c.body.externalId === `paylink-onboarding:${x.id}`)), uses().slice(-2).map((c) => c.body.externalId));
    check("the TIN field is never prefilled", !uses().some((c) => JSON.stringify(c.body.prefillFields || []).includes('"id":502')));
    let w9 = await state(adminA, onb1, "w9"), agr = await state(adminA, onb1, "contractor_agreement");
    check("W-9: awaiting contractor signature", w9?.state === "awaiting_contractor_signature" && w9.canCheck && !w9.canSend, w9);
    check("agreement: awaiting COMPANY signature first", agr?.state === "awaiting_company_signature" && agr.canCheck && !agr.canSend, agr);
    r = await adminA.req("POST", `/api/contractor-onboarding/${onb1}/esign/w9`);
    check("re-sending a distributed W-9 → 202 already_sent, no duplicate", r.status === 202 && r.body.outcome === "already_sent" && uses().length === 2, r.body);

    console.log("\n— 5. signing order is tracked —");
    const agrDoc = [...standIn.docs.values()].find((d) => d.templateId === 101)!;
    agrDoc.recipients = agrDoc.recipients.map((x) => ({ ...x, signingStatus: x.email === emailOf("adminA") ? "SIGNED" : "NOT_SIGNED" }));
    r = await adminA.req("POST", `/api/contractor-onboarding/${onb1}/esign/contractor_agreement/refresh`);
    check("check status: not completed yet", r.status === 200 && r.body.outcome === "not_completed", r.body);
    agr = await state(adminA, onb1, "contractor_agreement");
    check("agreement: company signed → awaiting CONTRACTOR signature", agr?.state === "awaiting_contractor_signature", agr);

    console.log("\n— 6. activation waits for both documents —");
    r = await adminA.req("POST", `/api/contractor-onboarding/${onb1}/review`, { decision: "approve", confirmIdVerified: true, confirmW9Reviewed: true, confirmationPhrase: "x", note: "Checked ID and W-9.", currentPassword: pw });
    const codes = (r.body?.findings || []).map((f: any) => f.code);
    check("approve before the documents are completed → 409 not_ready (agreement + W-9 not signed)", r.status === 409 && r.body.code === "not_ready" && codes.includes("w9_not_signed") && codes.includes("agreement_not_signed"), r.body);
    check("…contractor not activated", (await pool.query(`SELECT status FROM worker_onboarding WHERE id=$1`, [onb1])).rows[0].status !== "verified");

    console.log("\n— 7. the main Documenso webhook forwards onboarding events (payload never stored) —");
    const w9Doc = [...standIn.docs.values()].find((d) => d.templateId === 202 && d.recipients[0].email === p1.email)!;
    Object.assign(w9Doc, { status: "COMPLETED", pdf: PDF(w9Doc.envelopeId) });
    w9Doc.recipients = w9Doc.recipients.map((x) => ({ ...x, signingStatus: "SIGNED" }));
    const evSince = (await pool.query(`SELECT now() t`)).rows[0].t;
    // A real Documenso body: legacy numeric id + envelope id + our externalId (+ a typed value that must never be stored).
    const body = JSON.stringify({ event: "DOCUMENT_COMPLETED", createdAt: new Date().toISOString(),
      payload: { id: w9Doc.legacyId, envelopeId: w9Doc.envelopeId, externalId: w9Doc.externalId, formValues: { tin: FAKE_TIN } } });
    const hres = await fetch(`${server!.baseUrl}/api/webhooks/documenso`, { method: "POST", headers: { "content-type": "application/json", "x-documenso-secret": SECRET }, body });
    const hbody = await hres.json() as any;
    check("main webhook → onboarding path → completed", hres.status === 200 && hbody.outcome === "completed", hbody);
    check("…nothing written to webhook_events (no payload, no TIN)",
      (await pool.query(`SELECT count(*)::int n FROM webhook_events WHERE created_at >= $1 AND (payload::text LIKE $2 OR payload::text LIKE $3)`, [evSince, `%${w9Doc.envelopeId}%`, `%${FAKE_TIN}%`])).rows[0].n === 0);
    w9 = await state(adminA, onb1, "w9");
    check("W-9: completed, signed copy archived privately", w9?.state === "completed"
      && (await pool.query(`SELECT count(*)::int n FROM private_personnel_documents WHERE company_id=$1 AND document_kind='signed_w9'`, [co.A])).rows[0].n === 1, w9);
    const replay = await fetch(`${server!.baseUrl}/api/webhooks/documenso`, { method: "POST", headers: { "content-type": "application/json", "x-documenso-secret": SECRET }, body });
    check("replayed webhook → duplicate, nothing done twice", (await replay.json() as any).duplicate === true);
    const bad = await fetch(`${server!.baseUrl}/api/webhooks/documenso`, { method: "POST", headers: { "content-type": "application/json", "x-documenso-secret": "wrong" }, body });
    check("wrong secret → 401", bad.status === 401, bad.status);

    console.log("\n— 8. periodic sweep completes without any webhook —");
    agrDoc.recipients = agrDoc.recipients.map((x) => ({ ...x, signingStatus: "SIGNED" }));
    Object.assign(agrDoc, { status: "COMPLETED", pdf: PDF(agrDoc.envelopeId) });
    await pool.query(`UPDATE documenso_signature_requests SET updated_at = now() - interval '10 minutes' WHERE documenso_document_id=$1`, [agrDoc.envelopeId]);
    // The sweep runs in this process against the same disposable database (same settings as the server).
    process.env.DATABASE_URL = url;
    const { sweepOnboardingSignatures } = await import("../server/contractor-onboarding/esign-complete");
    const sw = await sweepOnboardingSignatures();
    check("sweep completed the signed agreement", sw.completed >= 1, sw);
    agr = await state(adminA, onb1, "contractor_agreement");
    check("agreement: completed (company + contractor signatures verified)", agr?.state === "completed", agr);

    console.log("\n— 9. a failed send keeps the contractor; retry without duplicates —");
    standIn.rejectTemplate.add(101);
    const p2 = person("Bea");
    r = await admin2A.req("POST", "/api/contractor-onboarding/full", { ...p2, companyId: co.A });
    check("201: W-9 sent, agreement refused by Documenso (provider_rejected)", r.status === 201 && r.body.documents.w9.outcome === "sent"
      && r.body.documents.contractor_agreement.outcome === "not_sent" && r.body.documents.contractor_agreement.code === "provider_rejected", r.body);
    const onb2 = r.body.onboardingId as string;
    check("…contractor record kept (exactly one)", (await workersWith(p2.email)) === 1);
    agr = await state(adminA, onb2, "contractor_agreement");
    check("…agreement status: failed (provider_rejected), Send again offered", agr?.state === "failed" && agr.code === "provider_rejected" && agr.canSend === true, agr);
    standIn.rejectTemplate.delete(101);
    await pool.query(`UPDATE users SET is_active = false WHERE id = $1`, [UID.admin2A]);
    await pool.query(`UPDATE company_signing_authority SET revoked_at = now() WHERE user_id = $1`, [UID.adminA]);
    r = await adminA.req("POST", `/api/contractor-onboarding/${onb2}/esign/contractor_agreement`);
    check("retry while its only authorized signer is inactive → 409 countersigner_not_configured", r.status === 409 && r.body.code === "countersigner_not_configured", r.body);
    agr = await state(adminA, onb2, "contractor_agreement");
    check("…that outcome is stored and shown (not just a toast)", agr?.state === "failed" && agr.code === "countersigner_not_configured", agr);
    await pool.query(`UPDATE users SET is_active = true WHERE id = $1`, [UID.admin2A]);
    const before = uses().length;
    r = await adminA.req("POST", `/api/contractor-onboarding/${onb2}/esign/contractor_agreement`);
    check("Send again → 200 sent, one new document, still one contractor", r.status === 200 && r.body.outcome === "sent" && uses().length === before + 1 && (await workersWith(p2.email)) === 1, r.body);
    agr = await state(adminA, onb2, "contractor_agreement");
    check("…agreement: awaiting company signature", agr?.state === "awaiting_company_signature", agr);
    r = await adminA.req("POST", "/api/contractor-onboarding/full", { ...p2, companyId: co.A });
    check("the same contractor again → 409 duplicate_email (no second record)", r.status === 409 && r.body.code === "duplicate_email" && (await workersWith(p2.email)) === 1, r.body);

    console.log("\n— 10. isolation —");
    r = await adminB.req("GET", `/api/contractor-onboarding/esign-state?companyId=${co.A}`);
    check("another tenant's admin cannot read A's delivery status (403/404)", r.status === 403 || r.status === 404, r.status);
    r = await adminB.req("POST", `/api/contractor-onboarding/${onb2}/esign/w9`);
    check("…nor send A's documents → 404", r.status === 404, r.status);
    r = await adminB.req("GET", "/api/contractor-onboarding/esign-state");
    check("…and B's own status has none of A's onboardings", r.status === 200 && !(onb1 in (r.body || {})) && !(onb2 in (r.body || {})), r.body);

    console.log("\n— 11. privacy —");
    const auditText = JSON.stringify((await pool.query(`SELECT after_json FROM onboarding_audit_log WHERE company_id=$1 AND event_type LIKE 'esign%'`, [co.A])).rows);
    check("audit holds codes and ids only (no emails, names, tokens, TIN)", ![p1.email, p2.email, "Alma", "Bea", "tok", FAKE_TIN, "/sign/"].some((s) => auditText.includes(s)), auditText.slice(0, 300));
    r = await adminA.req("GET", `/api/contractor-onboarding/esign-state?companyId=${co.A}`);
    check("status response has no Documenso ids, tokens or URLs", !/envelope_|tok\d|\/sign\/|standin/.test(r.text), r.text.slice(0, 200));
    const log = serverLogs + (server!.output() ?? "");
    check("server log never holds signer emails, tokens, signing URLs, the API key or a TIN",
      !!log && ![p1.email, p2.email, "tok1x", "/sign/tok", "standin-key", FAKE_TIN].some((s) => log.includes(s)), log.length);
    check("no request left for anything but the stand-in's template, document and envelope endpoints",
      standIn.calls.every((c) => c.path === "/template/use" || c.path.startsWith("/envelope/") || c.path.startsWith("/document?") || /^\/template\/[A-Za-z0-9_-]+$/.test(c.path)), standIn.calls.map((c) => c.path));
  } finally {
    if (server) await server.stop();
    await standIn.close();
    delete process.env.CONTRACTOR_ONBOARDING_ESIGN_ENABLED; delete process.env.DATABASE_URL;
    const workers = (await pool.query(`SELECT id FROM workers WHERE company_id = ANY($1)`, [companyIds])).rows.map((x: any) => x.id);
    const moreUsers = (await pool.query(`SELECT id FROM users WHERE worker_id = ANY($1) OR company_id = ANY($2)`, [workers, companyIds])).rows.map((x: any) => x.id);
    const allUsers = [...new Set([...userIds, ...moreUsers])];
    const envIds = [...standIn.docs.values()].flatMap((d) => [d.envelopeId, String(d.legacyId)]);
    await pool.query(`DELETE FROM session WHERE sess->>'userId' = ANY($1)`, [allUsers]).catch(() => {});
    await pool.query(`DELETE FROM webhook_events WHERE envelope_id = ANY($1) OR payload::text LIKE ANY($2)`, [envIds, envIds.filter((x) => x.startsWith("envelope_")).map((x) => `%${x}%`)]).catch(() => {});
    await pool.query(`DELETE FROM contractor_onboarding_esign_events WHERE documenso_document_id = ANY($1)`, [envIds]).catch(() => {});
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
