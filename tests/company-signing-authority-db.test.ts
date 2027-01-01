/**
 * Company signing authority (contractor-onboarding/signing-authority.ts) over
 * HTTP, against the real server and a stand-in Documenso.
 *
 * Only a company owner assigns and revokes; nobody signs by role, grant or
 * platform status alone; every change is audited; a revoked signer's later
 * signature is refused.
 *
 * Needs TEST_DATABASE_URL (a disposable database); skipped without it.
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
  if (!url) { console.log("TEST_DATABASE_URL not set — skipping company signing authority DB tests (0 run)."); return; }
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "signing-authority-test-"));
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
    await mkUser("ownerA", "owner", co.A); await mkUser("adminA", "admin", co.A); await mkUser("mgrA", "manager", co.A);
    await mkUser("empA", "employee", co.A); await mkUser("ownerB", "owner", co.B); await mkUser("platform", "platform_super_admin", null);
    const access = (key: string, c: string, role: string) => pool.query(`INSERT INTO company_user_access (user_id, company_id, role, is_active) VALUES ($1,$2,$3,true)`, [UID[key], c, role]);
    process.env.CONTRACTOR_ONBOARDING_ESIGN_ENABLED = "true";
    server = await startTestServer(url);
    const ownerA = await login("ownerA"), adminA = await login("adminA"), mgrA = await login("mgrA"), empA = await login("empA"), ownerB = await login("ownerB"), platform = await login("platform");
    const base = "/api/contractor-onboarding/signing-authority", atA = `?companyId=${co.A}`;
    const assign = (dev: Device, b: any, q = atA) => dev.req("POST", `${base}${q}`, { reason: "Board resolution 12", currentPassword: pw, ...b });
    const revoke = (dev: Device, id: string, b: any = {}, q = atA) => dev.req("POST", `${base}/${id}/revoke${q}`, { reason: "Left the role", currentPassword: pw, ...b });
    const view = async (dev: Device, q = atA) => (await dev.req("GET", `${base}${q}`)).body;
    const rowCount = async () => (await pool.query(`SELECT count(*)::int n FROM company_signing_authority WHERE company_id = ANY($1)`, [companyIds])).rows[0].n as number;
    const full = (dev: Device, tag: string) => dev.req("POST", "/api/contractor-onboarding/full", { ...person(tag), companyId: co.A });
    const firstSigner = () => uses().filter((c) => c.body.templateId === 101).at(-1)?.body.recipients[0].email;
    const agreementOf = (email: string) => [...standIn.docs.values()].filter((d) => d.templateId === 101 && d.recipients.some((x) => x.email === email)).at(-1)!;
    const hook = async (d: Doc) => {
      const res = await fetch(`${server!.baseUrl}/api/webhooks/documenso`, { method: "POST", headers: { "content-type": "application/json", "x-documenso-secret": SECRET },
        body: JSON.stringify({ event: "DOCUMENT_COMPLETED", createdAt: new Date().toISOString(), payload: { id: d.legacyId, envelopeId: d.envelopeId, externalId: d.externalId } }) });
      return await res.json() as any;
    };
    const signAll = (d: Doc, companySignedAt: Date) => {
      Object.assign(d, { status: "COMPLETED", pdf: PDF(d.envelopeId) });
      d.recipients = d.recipients.map((x, i) => ({ ...x, signingStatus: "SIGNED", signedAt: (i === 0 ? companySignedAt : new Date()).toISOString() }));
    };

    console.log("\n— 1. no one has authority by role —");
    for (const [kind, b] of [["w9", { templateId: "202", templateRecipientId: "7" }], ["contractor_agreement", { templateId: "101", templateRecipientId: "2", countersignerRecipientId: "1" }]] as const) {
      const t = await ownerA.req("PUT", `/api/contractor-onboarding/esign-templates/${kind}${atA}`, { ...b, enabled: true });
      check(`${kind} template saved`, t.status === 200, t.body);
    }
    for (const [who, dev] of [["owner", ownerA], ["admin", adminA], ["platform admin", platform]] as const) {
      const t = await full(dev, "None");
      check(`${who} without authority → 409, agreement has no authorized signer`, t.status === 409 && t.body.documents?.contractor_agreement?.code === "countersigner_not_configured", t.body);
    }
    check("…nothing created or sent", uses().length === 0 && (await workersWith(person("None").email)) === 0);
    let v = await view(ownerA);
    check("owner sees an empty list, can manage, candidates = owner + admin + manager only", v.canManage === true && v.authorities.length === 0
      && JSON.stringify(v.candidates.map((c: any) => c.userId).sort()) === JSON.stringify([UID.ownerA, UID.adminA, UID.mgrA].sort()), v);
    v = await view(adminA);
    check("admin can see the list but not manage it or list candidates", v.canManage === false && v.candidates.length === 0, v);

    console.log("\n— 2. only a company owner may assign —");
    let r = await assign(adminA, { userId: UID.adminA });
    check("admin assigning themselves → 403 owner_required", r.status === 403 && r.body.code === "owner_required", r.body);
    r = await assign(platform, { email: emailOf("platform") });
    check("platform admin assigning themselves → 403 owner_required", r.status === 403 && r.body.code === "owner_required", r.body);
    await access("platform", co.A, "tenant_owner");
    r = await assign(platform, { email: emailOf("platform") });
    check("…still 403 with an owner grant for the company", r.status === 403 && r.body.code === "owner_required", r.body);
    await pool.query(`DELETE FROM company_user_access WHERE user_id = $1`, [UID.platform]);
    for (const [who, dev] of [["manager", mgrA], ["employee", empA], ["another company's owner", ownerB]] as const) {
      r = await assign(dev, { userId: UID.adminA });
      check(`${who} → refused`, r.status === 403 || r.status === 404, r.status);
    }
    r = await ownerA.req("POST", `${base}${atA}`, { userId: UID.adminA, reason: "Board resolution 12", currentPassword: pw }, { csrf: false });
    check("owner without a CSRF token → 403", r.status === 403, r.status);
    r = await assign(ownerA, { userId: UID.adminA, currentPassword: "wrong" });
    check("wrong password → 403 reauth_required", r.status === 403 && r.body.code === "reauth_required", r.body);
    r = await assign(ownerA, { userId: UID.adminA, reason: " " });
    check("no reason → 400", r.status === 400 && r.body.code === "reason_required", r.body);
    for (const [who, b] of [["an employee", { userId: UID.empA }], ["another company's owner", { userId: UID.ownerB }], ["a platform admin by id", { userId: UID.platform }], ["an unknown email", { email: "nobody@example.test" }]] as const) {
      r = await assign(ownerA, b);
      check(`owner cannot give it to ${who} → 404`, r.status === 404 && r.body.code === "person_not_eligible", r.body);
    }
    check("no row was written by any refused attempt", (await rowCount()) === 0);

    console.log("\n— 3. assign, audit, sign —");
    r = await assign(ownerA, { userId: UID.adminA });
    check("owner assigns the admin → 200 assigned", r.status === 200 && r.body.outcome === "assigned", r.body);
    const adminAuthority = r.body.id as string;
    const twice = await Promise.all([assign(ownerA, { userId: UID.adminA }), assign(ownerA, { userId: UID.adminA })]);
    check("again (twice at once) → already_assigned, one row", twice.every((x) => x.body.outcome === "already_assigned" && x.body.id === adminAuthority) && (await rowCount()) === 1, twice.map((x) => x.body));
    const log = async () => (await pool.query(`SELECT * FROM authorization_audit_log WHERE company_id=$1 AND target_resource='company_signing_authority' ORDER BY created_at, id`, [co.A])).rows;
    let a = await log();
    check("audit: one entry with actor, target, company and reason; no email", a.length === 1 && a[0].change_type === "signing_authority_assigned" && a[0].actor_user_id === UID.ownerA && a[0].target_user_id === UID.adminA
      && a[0].note === "Board resolution 12" && a[0].after_value.includes(adminAuthority) && !JSON.stringify(a).includes("@"), a);
    r = await full(adminA, "Ada");
    check("admin with authority → sent, admin signs first", r.status === 201 && r.body.documents.contractor_agreement.outcome === "sent" && firstSigner() === emailOf("adminA"), r.body);
    r = await full(platform, "Plat");
    check("platform admin without authority creates → the company's only signer signs, not them", r.status === 201 && firstSigner() === emailOf("adminA"), r.body);
    r = await assign(ownerA, { email: emailOf("platform").toUpperCase() });
    check("owner names a platform admin by email → assigned", r.status === 200 && r.body.outcome === "assigned", r.body);
    const platformAuthority = r.body.id as string;
    r = await full(platform, "Plat2");
    check("…now the platform admin signs what they create", r.status === 201 && firstSigner() === emailOf("platform"), r.body);
    r = await full(ownerA, "Own");
    check("two signers, sender is neither → 409 (a person must choose)", r.status === 409 && r.body.documents?.contractor_agreement?.code === "countersigner_not_configured", r.body);
    // Startup also records home admins as access grants, so both the role and the grant have to go.
    await pool.query(`UPDATE users SET role='employee' WHERE id=$1`, [UID.adminA]);
    await pool.query(`UPDATE company_user_access SET is_active=false WHERE user_id=$1`, [UID.adminA]);
    v = await view(ownerA);
    check("holder who lost the admin role: shown as unable to sign", v.authorities.find((x: any) => x.id === adminAuthority)?.effective === false, v.authorities);
    await pool.query(`UPDATE users SET role='admin' WHERE id=$1`, [UID.adminA]);
    await pool.query(`UPDATE company_user_access SET is_active=true WHERE user_id=$1`, [UID.adminA]);

    console.log("\n— 4. revoke —");
    for (const [who, dev] of [["admin", adminA], ["platform admin", platform], ["another company's owner", ownerB]] as const) {
      r = await revoke(dev, adminAuthority);
      check(`${who} cannot revoke`, r.status === 403 || r.status === 404, r.status);
    }
    r = await revoke(ownerB, adminAuthority, {}, `?companyId=${co.B}`);
    check("another owner, through their own company → 404 not_found", r.status === 404 && r.body.code === "not_found", r.body);
    const beforeRevoke = new Date(Date.now() - 60_000);
    r = await revoke(ownerA, adminAuthority);
    check("owner revokes → 200, says two unfinished agreements name them", r.status === 200 && r.body.outcome === "revoked" && r.body.awaitingSignature === 2, r.body);
    r = await revoke(ownerA, adminAuthority);
    check("again → already_revoked", r.status === 200 && r.body.outcome === "already_revoked", r.body);
    a = await log();
    check("audit: assigned ×2, revoked ×1 (repeat adds nothing)", a.length === 3 && a.filter((x: any) => x.change_type === "signing_authority_revoked").length === 1, a);
    const signedBefore = agreementOf(person("Ada").email); signAll(signedBefore, beforeRevoke);
    let h = await hook(signedBefore);
    check("company signed before the revocation → completed", h.outcome === "completed", h);
    const signedAfter = agreementOf(person("Plat").email); signAll(signedAfter, new Date(Date.now() + 5_000));
    h = await hook(signedAfter);
    check("company signed after the revocation → refused (signer_authority_revoked)", h.outcome === "verification_failed"
      && (await pool.query(`SELECT count(*)::int n FROM onboarding_audit_log WHERE company_id=$1 AND event_type='esign_verification_failed' AND after_json LIKE '%signer_authority_revoked%'`, [co.A])).rows[0].n === 1, h);
    check("…agreement step not completed", (await pool.query(`SELECT s.status FROM onboarding_steps s JOIN workers w ON w.id=s.worker_id WHERE lower(w.email)=$1 AND s.step_key='contractor_agreement'`, [person("Plat").email])).rows[0].status !== "completed");
    r = await assign(ownerA, { userId: UID.adminA, reason: "Reinstated by owner" });
    check("assign again → a new row; the old one stays in the history", r.status === 200 && r.body.outcome === "assigned" && r.body.id !== adminAuthority, r.body);
    v = await view(ownerA);
    const old = v.authorities.find((x: any) => x.id === adminAuthority);
    check("history shows who gave it, who revoked it, when and why", old?.revokedAt && old.grantedBy === "ownerA Rep" && old.revokedBy === "ownerA Rep" && old.grantReason === "Board resolution 12" && old.revokeReason === "Left the role", old);
    check("times are right (revoked within the last minute)", Math.abs(Date.now() - Date.parse(old.revokedAt)) < 60_000, old);
    r = await revoke(ownerA, platformAuthority);
    r = await full(platform, "Plat3");
    check("platform admin after revocation: the remaining company signer signs", r.status === 201 && firstSigner() === emailOf("adminA"), r.body);
    v = await view(ownerB, `?companyId=${co.B}`);
    check("company B sees none of A's signers", v.canManage === true && v.authorities.length === 0, v);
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
    await pool.query(`DELETE FROM company_signing_authority WHERE company_id = ANY($1)`, [companyIds]).catch(() => {});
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
