/**
 * Automatic onboarding delivery, company ownership and company readiness —
 * against the real server, a DISPOSABLE database at the current schema (every
 * migration applied, e.g. a schema-only copy), an in-test SMTP sink and an
 * in-test Documenso stand-in. No real email or document can leave.
 *
 * Skips (exit 0) without TEST_DATABASE_URL.
 */
import crypto from "node:crypto";
import http from "node:http";
import net from "node:net";
import bcrypt from "bcrypt";
import { Pool } from "pg";
import { startTestServer } from "../scripts/cross-tenant-negative-tests/server-harness";

const FORBIDDEN = [/staging/i, /production/i, /^prod$/i, /apppaylinkstaging/i, /apppaylinkmain/i, /paylinkapp/i];
let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { passed++; console.log(`  ✓  ${name}`); }
  else { failed++; console.error(`  ✗  ${name}${detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 400)}` : ""}`); }
}

/** Minimal SMTP sink: EHLO/AUTH/MAIL/RCPT/DATA. mode "fail" answers 451 to DATA. */
function startSmtpSink(): Promise<{ port: number; messages: { rcpt: string[]; raw: string }[]; setMode(m: "ok" | "fail"): void; close(): Promise<void> }> {
  const messages: { rcpt: string[]; raw: string }[] = [];
  let mode: "ok" | "fail" = "ok";
  const server = net.createServer((sock) => {
    let buf = "", inData = false, authStep = 0; let cur = { rcpt: [] as string[], raw: "" };
    sock.write("220 sink.local ESMTP\r\n");
    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      for (;;) {
        if (inData) {
          const end = buf.indexOf("\r\n.\r\n"); if (end < 0) return;
          cur.raw = buf.slice(0, end); buf = buf.slice(end + 5); inData = false;
          if (mode === "fail") sock.write("451 4.3.0 try again later\r\n"); else { messages.push(cur); sock.write("250 2.0.0 queued\r\n"); }
          cur = { rcpt: [], raw: "" }; continue;
        }
        const i = buf.indexOf("\r\n"); if (i < 0) return;
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (authStep === 1) { authStep = 2; sock.write("334 UGFzc3dvcmQ6\r\n"); continue; }
        if (authStep === 2) { authStep = 0; sock.write("235 2.7.0 ok\r\n"); continue; }
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === "EHLO") sock.write("250-sink.local\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n");
        else if (cmd === "HELO") sock.write("250 sink.local\r\n");
        else if (cmd === "AUTH") { if (/LOGIN/i.test(line)) { authStep = 1; sock.write("334 VXNlcm5hbWU6\r\n"); } else sock.write("235 2.7.0 ok\r\n"); }
        else if (cmd === "RCPT") { cur.rcpt.push(line); sock.write("250 2.1.5 ok\r\n"); }
        else if (cmd === "DATA") { inData = true; sock.write("354 go\r\n"); }
        else if (cmd === "QUIT") { sock.write("221 bye\r\n"); sock.end(); }
        else sock.write("250 ok\r\n");
      }
    });
    sock.on("error", () => {});
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
    const port = (server.address() as net.AddressInfo).port;
    resolve({ port, messages, setMode: (m) => { mode = m; }, close: () => new Promise((r) => server.close(() => r())) });
  }));
}
/** Decode the message body (quoted-printable / base64 parts) to plain text for inspection. */
function decodeMail(raw: string): string {
  let out = raw.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  for (const m of raw.matchAll(/Content-Transfer-Encoding: base64\r?\n\r?\n([A-Za-z0-9+/=\r\n]+)/g)) out += "\n" + Buffer.from(m[1].replace(/\s+/g, ""), "base64").toString("utf8");
  return out;
}
const tokenFrom = (text: string) => /\/accept-invite\?token=([A-Za-z0-9_\-%]+)/.exec(text)?.[1];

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
  async req(method: string, path: string, body?: unknown, opts: { csrf?: boolean } = {}) {
    const headers: Record<string, string> = {};
    if (this.jar.size) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
    if (body !== undefined) headers["content-type"] = "application/json";
    const csrf = this.jar.get("csrf_token");
    if (opts.csrf !== false && method !== "GET" && csrf) headers["x-csrf-token"] = decodeURIComponent(csrf);
    const res = await fetch(`${this.base}${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: "manual" });
    this.absorb(res);
    const text = await res.text();
    let json: any; try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: res.status, body: json, text };
  }
}

type Captured = { method: string; path: string; auth: string | undefined; body: any };
/** Template slots: company signer 1 then contractor 2 (sequential); 7 = a single-signer slot. */
const TEMPLATE_SETUP = { templateMeta: { signingOrder: "SEQUENTIAL" }, recipients: [{ id: 1, role: "SIGNER", signingOrder: 1 }, { id: 2, role: "SIGNER", signingOrder: 2 }, { id: 7, role: "SIGNER", signingOrder: 3 }] };
/**
 * Documenso v2 stand-in: /template/use, /envelope/:id, GET /document (list by template, with externalId).
 * mode "fail" → 500 and nothing created; "fail_after_create" → creates the document, then answers 500
 * (a lost answer); "reject" → 400. delayMs slows /template/use.
 */
type Mode = "ok" | "fail" | "fail_after_create" | "reject";
function startDocumensoStandIn(): Promise<{ url: string; calls: Captured[]; docs: Map<string, any>; setMode(m: Mode): void; setDelay(ms: number): void; close(): Promise<void> }> {
  return new Promise((resolve) => {
    const calls: Captured[] = []; let mode: Mode = "ok"; let delayMs = 0; let n = 0;
    const docs = new Map<string, any>();
    const server = http.createServer((req, res) => {
      let raw = ""; req.on("data", (c) => (raw += c));
      req.on("end", async () => {
        const p = (req.url || "").replace(/^\/api\/v2/, "");
        let body: any; try { body = raw ? JSON.parse(raw) : undefined; } catch { body = raw; }
        calls.push({ method: req.method!, path: p, auth: req.headers.authorization, body });
        const send = (s: number, j: unknown) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(j)); };
        const tm = /^\/template\/([A-Za-z0-9_-]+)$/.exec(p);
        if (req.method === "GET" && tm) return send(200, { id: Number(tm[1]), fields: [], ...TEMPLATE_SETUP });
        if (req.method === "POST" && p === "/template/use") {
          if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
          if (mode === "fail") return send(500, { message: `boom for ${body?.recipients?.[0]?.email}` });
          if (mode === "reject") return send(400, { message: `bad recipient ${body?.recipients?.[0]?.email}` });
          const id = `env_${++n}`;
          const doc = { id, status: "PENDING", recipients: (body.recipients || []).map((r: any, i: number) => ({ id: 900 + i, email: r.email, name: r.name, token: `tok${n}x${i}` })) };
          docs.set(id, { ...doc, templateId: body.templateId, externalId: body.externalId ?? null, createdAt: new Date().toISOString() });
          if (mode === "fail_after_create") return send(500, { message: "gateway timeout after create" });
          return send(200, doc);
        }
        if (req.method === "GET" && p.startsWith("/document?")) {
          const q = new URLSearchParams(p.slice("/document?".length));
          const data = [...docs.values()].filter((d) => String(d.templateId) === q.get("templateId")).reverse()
            .map((d, i) => ({ id: 5000 + i, envelopeId: d.id, externalId: d.externalId, templateId: d.templateId, createdAt: d.createdAt }));
          return send(200, { data, count: data.length, currentPage: 1, perPage: 50, totalPages: 1 });
        }
        const m = /^\/envelope\/([^/]+)$/.exec(p);
        if (req.method === "GET" && m && docs.has(m[1])) return send(200, docs.get(m[1]));
        return send(404, { message: "not found" });
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as any).port;
      resolve({ url: `http://127.0.0.1:${port}`, calls, docs, setMode: (m) => { mode = m; }, setDelay: (ms) => { delayMs = ms; }, close: () => new Promise((r) => server.close(() => r())) });
    });
  });
}


async function main() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) { console.log("TEST_DATABASE_URL not set — skipping automatic onboarding delivery DB tests (0 run)."); return; }
  for (const p of FORBIDDEN) if (p.test(url)) throw new Error("TEST_DATABASE_URL looks like staging/production. Refusing.");
  const pool = new Pool({ connectionString: url, max: 4 });
  const one = async (q: string, a: unknown[] = []) => (await pool.query(q, a)).rows[0];
  if (FORBIDDEN.some((p) => p.test(String(process.env.PGDATABASE ?? "")))) throw new Error("protected database name");
  if (!(await one(`SELECT to_regclass('public.company_signing_authority') IS NOT NULL AND to_regclass('public.contractor_onboarding_esign_templates') IS NOT NULL AS ok`)).ok) throw new Error("apply every migration first");
  if ((await one(`SELECT count(*)::int n FROM smtp_config WHERE is_configured`)).n > 0) throw new Error("smtp_config is configured — refusing (mail must only reach the sink)");

  const sink = await startSmtpSink(); const doc = await startDocumensoStandIn();
  for (const k of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "OPENAI_API_KEY", "XAI_API_KEY", "MYPAYLINK_DOCUMENSO_BASE_URL", "DOCUMENSO_BASE_URL", "DOCUMENSO_API_KEY", "DOCUMENSO_ENABLED"]) delete process.env[k];
  Object.assign(process.env, {
    SMTP_HOST: "127.0.0.1", SMTP_PORT: String(sink.port), SMTP_USER: "sink", SMTP_PASS: "sink", SMTP_FROM: "noreply@sink.local", SMTP_TLS: "false", APP_BASE_URL: "http://onboarding.invalid",
    DOCUMENSO_URL: doc.url, MYPAYLINK_DOCUMENSO_API_KEY: "standin", DOCUMENSO_WEBHOOK_SECRET: "standin-secret", CONTRACTOR_ONBOARDING_ESIGN_ENABLED: "true",
  });
  const sfx = crypto.randomBytes(3).toString("hex"), pw = `Pw-${sfx}-auto`, hash = await bcrypt.hash(pw, 10);
  const mailTo = (who: string) => sink.messages.filter((m) => m.rcpt.some((r) => r.toLowerCase().includes(who.toLowerCase())));
  const docsTo = (who: string) => doc.calls.filter((c) => c.path === "/template/use" && JSON.stringify(c.body?.recipients ?? "").includes(who));
  const tokenIn = (raw: string) => decodeURIComponent(/token=([A-Za-z0-9_%-]+)/.exec(decodeMail(raw))?.[1] ?? "");
  const mkTenant = async (n: string) => (await one(`INSERT INTO tenants (name, slug, status) VALUES ($1,$1,'active') RETURNING id`, [`zz-auto-${n}-${sfx}`])).id as string;
  const mkCompany = async (n: string, tenant: string, demo = false) => {
    const id = crypto.randomUUID();
    await pool.query(`INSERT INTO companies (id, name, subscription_status, is_demo) VALUES ($1,$2,'active',$3)`, [id, `ZZ AUTO ${n} ${sfx}`, demo]);
    await pool.query(`INSERT INTO tenant_companies (tenant_id, company_id, is_primary) VALUES ($1,$2,$3)`, [tenant, id, n !== "A2"]);
    return id;
  };
  const mkUser = async (n: string, role: string, company: string | null) => {
    const id = crypto.randomUUID();
    await pool.query(`INSERT INTO users (id, username, password, role, company_id, is_active) VALUES ($1,$2,$3,$4,$5,true)`, [id, `zz_auto_${n}_${sfx}`, hash, role, company]);
    return id;
  };
  let server: Awaited<ReturnType<typeof startTestServer>> | undefined;
  const login = async (n: string) => {
    const d = new Device(server!.baseUrl);
    const r = await d.req("POST", "/api/auth/login", { username: `zz_auto_${n}_${sfx}`, password: pw });
    if (r.status !== 200) throw new Error(`login ${n} ${r.status} ${r.text.slice(0, 200)}`);
    await d.req("GET", "/api/auth/me"); return d;
  };
  try {
    const tA = await mkTenant("a"), tB = await mkTenant("b"), tD = await mkTenant("d");
    const A = await mkCompany("A", tA), A2 = await mkCompany("A2", tA), B = await mkCompany("B", tB), D = await mkCompany("D", tD, true);
    const ownerId = await mkUser("owner", "admin", A2);
    await mkUser("plat", "platform_super_admin", null); await mkUser("adminB", "admin", B); await mkUser("mgr", "contractor", A2); await mkUser("demo", "admin", D);
    server = await startTestServer(url);
    const plat = await login("plat"), owner = await login("owner"), adminB = await login("adminB"), notAdmin = await login("mgr"), demo = await login("demo");
    const ready = async (d: Device, c = A) => (await d.req("GET", `/api/contractor-onboarding/company-readiness?companyId=${c}`));
    const item = (r: any, k: string) => r.body?.items?.find((i: any) => i.key === k);
    const ownerMail = `owner-${sfx}@example.test`;

    console.log("\n— readiness before setup —");
    let r = await ready(plat);
    check("eight items, each open one with an action", r.status === 200 && r.body.items.length === 8 && r.body.items.every((i: any) => i.ready || !!i.action), r.body);
    check("owner, administrator, signer and templates are open; integration and email are ready",
      ["owner", "administrator", "signer", "agreement_template", "w9_template", "contractor_onboarding"].every((k) => item(r, k)?.ready === false) && ["esign_integration", "invitation_delivery"].every((k) => item(r, k)?.ready === true), r.body?.items);
    check("another tenant's administrator cannot see it", (await ready(adminB)).status >= 403);

    console.log("\n— ownership —");
    const offer = (d: Device, body: object) => d.req("POST", "/api/company-ownership/offer", { companyId: A, email: ownerMail, currentPassword: pw, ...body });
    r = await offer(plat, { currentPassword: "wrong" }); check("offer needs the caller's password", r.status === 403 && r.body?.code === "reauth_required", r.body);
    r = await offer(adminB, {}); check("another tenant cannot offer", r.status >= 403 && r.status <= 404, r.status);
    check("…nothing was sent", sink.messages.length === 0);
    r = await offer(plat, {}); check("platform administrator offers ownership of an ownerless company", r.status === 200, r.body);
    const tok = tokenIn(mailTo(ownerMail)[0]?.raw ?? "");
    check("link goes only to the named address; nobody is an owner yet", sink.messages.length === 1 && !!tok && item(await ready(plat), "owner")?.ready === false);
    const accept = (d: Device, token = tok, currentPassword = pw) => d.req("POST", "/api/company-ownership/accept", { token, currentPassword });
    r = await accept(plat); check("a platform account cannot accept", r.status === 403 && r.body?.code === "platform_account", r.body);
    r = await accept(adminB); check("an account of another organization cannot accept", r.status === 409 && r.body?.code === "other_organization", r.body);
    r = await accept(notAdmin); check("a contractor account cannot accept", r.status === 403 && r.body?.code === "not_administrator", r.body);
    r = await accept(owner, tok, "wrong"); check("accepting needs the recipient's password", r.status === 403, r.status);
    await pool.query(`UPDATE users SET email=$1 WHERE username=$2`, [ownerMail.toUpperCase(), `zz_auto_mgr_${sfx}`]);
    r = await accept(owner); check("an address another account already uses is refused", r.status === 409 && r.body?.code === "email_in_use", r.body);
    await pool.query(`UPDATE users SET email=NULL WHERE username=$1`, [`zz_auto_mgr_${sfx}`]);
    const two = await Promise.all([accept(owner), accept(owner)]);
    check("accepted exactly once under a double click", two.filter((x) => x.status === 200).length === 1, two.map((x) => x.status));
    const g = (await pool.query(`SELECT company_id, role, is_active FROM company_user_access WHERE user_id=$1 AND role='tenant_owner'`, [ownerId])).rows;
    check("owner grant for that company only", g.length === 1 && g[0].company_id === A && g[0].is_active, g);
    const u = await one(`SELECT email, email_verified_at, role, company_id FROM users WHERE id=$1`, [ownerId]);
    check("email added and verified; role and home company unchanged", u.email === ownerMail && !!u.email_verified_at && u.role === "admin" && u.company_id === A2, u);
    r = await offer(plat, {}); check("the platform cannot offer once there is an owner", r.status === 403 && r.body?.code === "owner_required", r.body);
    const aud = (await pool.query(`SELECT change_type, after_value FROM authorization_audit_log WHERE company_id=$1 AND target_resource='company_ownership'`, [A])).rows;
    check("offer and acceptance audited without the address", ["company_ownership_offered", "company_ownership_accepted"].every((c) => aud.some((a: any) => a.change_type === c)) && !JSON.stringify(aud).includes(ownerMail), aud);

    console.log("\n— signing authority and templates —");
    const sign = (c: string) => owner.req("POST", `/api/contractor-onboarding/signing-authority?companyId=${c}`, { userId: ownerId, reason: "Signs for the company", currentPassword: pw });
    r = await sign(A2); check("owning one company gives no say over another", r.status === 403 && r.body?.code === "owner_required", r.body);
    r = await sign(A); check("the owner gives signing authority for their company", r.status === 200, r.body);
    r = await owner.req("PUT", `/api/contractor-onboarding/esign-templates/contractor_agreement?companyId=${A}`, { templateId: "101", countersignerRecipientId: "1", templateRecipientId: "2", enabled: true });
    check("agreement template saved", r.status === 200, r.body);
    r = await owner.req("PUT", `/api/contractor-onboarding/esign-templates/w9?companyId=${A}`, { templateId: "102", templateRecipientId: "7", enabled: true });
    check("W-9 template saved", r.status === 200, r.body);
    r = await ready(owner); check("every readiness item is ready", r.body?.ready === true, r.body?.items?.filter((i: any) => !i.ready));

    {
      process.env.CONTRACTOR_ONBOARDING_ESIGN_ENABLED = "false";
      const off = await startTestServer(url).finally(() => { process.env.CONTRACTOR_ONBOARDING_ESIGN_ENABLED = "true"; });
      try {
        const d = new Device(off.baseUrl); await d.req("POST", "/api/auth/login", { username: `zz_auto_owner_${sfx}`, password: pw });
        r = await ready(d); const open = (r.body?.items ?? []).filter((i: any) => !i.ready).map((i: any) => i.key).join();
        check("templates can be confirmed before the e-signature switch is on; only the switch is left", open === "esign_integration,contractor_onboarding" && r.body?.ready === false, open);
      } finally { await off.stop(); }
    }

    console.log("\n— one action onboards a contractor —");
    const add = (email: string) => owner.req("POST", "/api/contractor-onboarding", { companyId: A, firstName: "Ann", lastName: "Auto", email });
    const e1 = `ann-${sfx}@example.test`;
    r = await add(e1); const c1 = r.body;
    check("created, with the invitation, W-9 and agreement sent", r.status === 201 && c1.delivery?.invite?.outcome === "sent" && c1.delivery?.documents?.w9?.outcome === "sent" && c1.delivery?.documents?.contractor_agreement?.outcome === "sent", r.body);
    check("one invitation email; one W-9 and one agreement in Documenso", mailTo(e1).length === 1 && docsTo(e1).length === 2, [mailTo(e1).length, docsTo(e1).length]);
    const w = await one(`SELECT is_active FROM workers WHERE id=$1`, [c1.workerId]);
    check("the worker stays inactive until approval", w.is_active === false);
    r = await add(e1); check("adding the same person again creates and sends nothing", r.status === 409 && mailTo(e1).length === 1 && docsTo(e1).length === 2, r.status);
    r = await new Device(server.baseUrl).req("POST", "/api/account-invites/accept", { token: tokenIn(mailTo(e1)[0].raw), username: `zz_auto_ann_${sfx}`, password: pw });
    await new Promise((res) => setTimeout(res, 1500));
    check("account setup does not send the documents again", r.status === 201 && docsTo(e1).length === 2, docsTo(e1).length);

    console.log("\n— failures keep the worker and can be retried —");
    const e2 = `bea-${sfx}@example.test`;
    doc.setMode("reject"); sink.setMode("fail");
    r = await add(e2); const c2 = r.body;
    check("worker and onboarding kept; each failure reported", r.status === 201 && !!c2.workerId && [c2.delivery?.invite, c2.delivery?.documents?.w9, c2.delivery?.documents?.contractor_agreement].every((x: any) => x?.outcome === "not_sent" && !!x.message), r.body);
    r = await owner.req("GET", `/api/contractor-onboarding/esign-state?companyId=${A}`);
    check("the page shows both documents as failed with a retry", ["w9", "contractor_agreement"].every((k) => r.body?.[c2.onboardingId]?.[k]?.state === "failed" && r.body[c2.onboardingId][k].canSend), r.body?.[c2.onboardingId]);
    doc.setMode("ok"); sink.setMode("ok");
    r = await owner.req("POST", `/api/contractor-onboarding/${c2.onboardingId}/invite`); check("invitation retry works", r.status === 200 && mailTo(e2).length === 1, r.body);
    r = await owner.req("POST", `/api/contractor-onboarding/${c2.onboardingId}/esign/w9`); check("W-9 retry works before the account exists", r.status === 200 && r.body?.outcome === "sent", r.body);
    const before = docsTo(e2).length;
    r = await new Device(server.baseUrl).req("POST", "/api/account-invites/accept", { token: tokenIn(mailTo(e2)[0].raw), username: `zz_auto_bea_${sfx}`, password: pw });
    for (let i = 0; i < 20 && docsTo(e2).length === before; i++) await new Promise((res) => setTimeout(res, 250));
    check("finishing account setup sends the one document still outstanding", r.status === 201 && docsTo(e2).length === before + 1, [before, docsTo(e2).length]);

    console.log("\n— Workers page, existing contractors, demo companies —");
    const e3 = `cal-${sfx}@example.test`, e4 = `dee-${sfx}@example.test`;
    const worker = (d: Device, c: string, email: string, extra: object = {}) => d.req("POST", "/api/workers", { companyId: c, firstName: "Cal", lastName: "Hourly", email, workerType: "contractor", workerGroup: "1099_contractor", contractorType: "hourly", status: "active", payRate: "25.00", ...extra });
    r = await worker(owner, A, e3);
    check("hourly contractor added from Workers: everything sent", r.status === 201 && r.body?.contractorOnboarding?.delivery?.invite?.outcome === "sent" && mailTo(e3).length === 1 && docsTo(e3).length === 2, r.body?.contractorOnboarding ?? r.body);
    r = await worker(owner, A, e4, { account: { mode: "invite" } });
    check("choosing the account invite as well sends one invitation, not two", r.status === 201 && mailTo(e4).length === 1 && docsTo(e4).length === 2, [r.status, mailTo(e4).length]);
    const exId = crypto.randomUUID(), e5 = `eve-${sfx}@example.test`;
    await pool.query(`INSERT INTO workers (id, company_id, first_name, last_name, email, worker_type, worker_group, status, is_active, employee_number) VALUES ($1,$2,'Eve','Existing',$3,'contractor','1099_contractor','active',true,$4)`, [exId, A, e5, `9${Math.floor(Math.random() * 9000 + 1000)}`]);
    r = await owner.req("POST", `/api/workers/${exId}/contractor-onboarding/start`, {});
    check("starting onboarding for an existing contractor sends everything", r.status === 201 && r.body?.delivery?.invite?.outcome === "sent" && mailTo(e5).length === 1 && docsTo(e5).length === 2, r.body);
    r = await owner.req("POST", `/api/workers/${exId}/contractor-onboarding/start`, {});
    check("starting again sends nothing more and creates no second worker", r.status === 200 && mailTo(e5).length === 1 && docsTo(e5).length === 2 && (await one(`SELECT count(*)::int n FROM workers WHERE email=$1`, [e5])).n === 1, r.body);
    await pool.query(`UPDATE workers SET status='terminated', is_active=false WHERE id=$1`, [exId]);
    await pool.query(`UPDATE worker_onboarding SET status='cancelled' WHERE worker_id=$1`, [exId]);
    r = await owner.req("POST", `/api/workers/${exId}/contractor-onboarding/start`, {});
    check("a terminated worker cannot be onboarded", r.status === 409 && mailTo(e5).length === 1, r.body);
    const e6 = `dem-${sfx}@example.test`;
    r = await worker(demo, D, e6);
    check("a demo company never sends real email or documents", r.status === 201 && mailTo(e6).length === 0 && docsTo(e6).length === 0, r.body?.contractorOnboarding ?? r.body);

    console.log("\n— contract signers —");
    const cc = await one(`INSERT INTO contractor_contracts (company_id, contractor_id, title, status) VALUES ($1,$2,'ZZ contract','draft') RETURNING id`, [A, c1.workerId]);
    const e7 = `wit-${sfx}@example.test`;
    r = await owner.req("POST", `/api/contractor-contracts/${cc.id}/add-signer`, { name: "Wit Ness", email: e7, role: "witness" });
    check("adding a signer sends no email when Documenso will send the request", r.status === 201 && mailTo(e7).length === 0, [r.status, r.text.slice(0, 200)]);
    check("every message went to a test address", sink.messages.every((m) => m.rcpt.every((x) => /@example\.test/i.test(x))));
  } finally {
    if (server) await server.stop();
    await sink.close(); await doc.close(); await pool.end();
  }
  console.log(`\nautomatic onboarding delivery DB: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
