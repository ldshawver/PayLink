/**
 * The whole contractor lifecycle with brand-new people, over the real server, a
 * DISPOSABLE database, a local mail sink and a local Documenso stand-in:
 * one administrator action → invitation, W-9 and agreement → account → signatures
 * → ID and emergency contact → approval → Job Board → proposal → contract →
 * signatures → invoice. Run for a project contractor, an hourly contractor and a
 * worker who already existed. Skips (exit 0) without TEST_DATABASE_URL.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import bcrypt from "bcrypt";
import { Pool } from "pg";
import { startTestServer } from "../scripts/cross-tenant-negative-tests/server-harness";

const FORBIDDEN = [/staging/i, /production/i, /apppaylink/i, /paylinkapp/i];
let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { passed++; console.log(`  ✓  ${name}`); } else { failed++; console.error(`  ✗  ${name} — ${JSON.stringify(detail)?.slice(0, 600)}`); }
}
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
function decodeMail(raw: string): string {
  let out = raw.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  for (const m of raw.matchAll(/Content-Transfer-Encoding: base64\r?\n\r?\n([A-Za-z0-9+/=\r\n]+)/g)) out += "\n" + Buffer.from(m[1].replace(/\s+/g, ""), "base64").toString("utf8");
  return out;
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
  async req(method: string, p: string, body?: unknown, opts: { csrf?: boolean; key?: string } = {}) {
    const headers: Record<string, string> = opts.key ? { "idempotency-key": opts.key } : {};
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

/** One Documenso account: templates (onboarding) and envelopes (contracts). */
async function startDocumenso() {
  const docs = new Map<string, any>(); let n = 0;
  const pdf = () => Buffer.from(`%PDF-1.7\n% ${crypto.randomBytes(16).toString("hex")}\n%%EOF\n`);
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []; req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8"), p = (req.url || "").replace(/^\/api\/v2(-beta)?/, "");
      const send = (s: number, j: unknown) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(j)); };
      const make = (recipients: any[], status: string, extra: object) => {
        const id = `env_${++n}`; docs.set(id, { id, status, fields: [], pdf: pdf(), envelopeItems: [{ id: `item_${id}` }], ...extra,
          recipients: recipients.map((r, i) => ({ id: n * 10 + i, email: r.email, name: r.name, signingOrder: r.signingOrder ?? i + 1, token: `tok${n}x${i}`, signingStatus: "NOT_SIGNED" })) });
        const d = docs.get(id); return { id, status, recipients: d.recipients };
      };
      const tm = /^\/template\/(\d+)$/.exec(p);
      if (req.method === "GET" && tm) return send(200, { id: Number(tm[1]), fields: [], templateMeta: { signingOrder: "SEQUENTIAL" }, recipients: [{ id: 1, role: "SIGNER", signingOrder: 1 }, { id: 2, role: "SIGNER", signingOrder: 2 }, { id: 7, role: "SIGNER", signingOrder: 3 }] });
      if (p === "/template/use") { const b = JSON.parse(raw); return send(200, make(b.recipients, "PENDING", { templateId: b.templateId, redirect: b.override?.redirectUrl })); }
      if (p === "/envelope/create") { const b = JSON.parse(/name="payload"\r\n\r\n([\s\S]*?)\r\n--/.exec(raw)![1]); return send(200, make(b.recipients, "DRAFT", { redirect: b.meta?.redirectUrl })); }
      if (p === "/envelope/distribute") { const d = docs.get(JSON.parse(raw).envelopeId); d.status = "PENDING"; return send(200, { recipients: d.recipients }); }
      const it = /^\/envelope\/item\/item_([^/]+)\/download$/.exec(p); if (it && docs.has(it[1])) { res.writeHead(200, { "content-type": "application/pdf" }); return res.end(docs.get(it[1]).pdf); }
      const m = /^\/envelope\/([^/]+)$/.exec(p); if (m && docs.has(m[1])) { const { pdf: _pdf, ...d } = docs.get(m[1]); return send(200, d); }
      return send(404, { message: "not found" });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as any).port}`, docs, close: () => new Promise<void>((r) => server.close(() => r())) };
}

async function main() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) { console.log("TEST_DATABASE_URL not set — skipping contractor lifecycle DB tests (0 run)."); return; }
  if (FORBIDDEN.some((p) => p.test(url))) throw new Error("TEST_DATABASE_URL looks like staging/production. Refusing.");
  const pool = new Pool({ connectionString: url, max: 4 }); const q = async (s: string, a: unknown[] = []) => (await pool.query(s, a)).rows as any[];
  if ((await q(`SELECT 1 FROM smtp_config WHERE is_configured`)).length) throw new Error("smtp_config is configured — refusing (mail must only reach the sink)");
  const sink = await startSmtpSink(), doc = await startDocumenso(), dir = fs.mkdtempSync(path.join(os.tmpdir(), "lifecycle-")), SECRET = crypto.randomBytes(8).toString("hex");
  for (const k of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "OPENAI_API_KEY", "XAI_API_KEY", "MYPAYLINK_DOCUMENSO_BASE_URL", "DOCUMENSO_BASE_URL", "DOCUMENSO_API_KEY", "MYPAYLINK_DOCUMENSO_WEBHOOK_SECRET", "MYPAYLINK_DOCUMENSO_ENABLED", "DOCUMENSO_ENABLED"]) delete process.env[k];
  Object.assign(process.env, { SMTP_HOST: "127.0.0.1", SMTP_PORT: String(sink.port), SMTP_USER: "sink", SMTP_PASS: "sink", SMTP_FROM: "noreply@sink.local", SMTP_TLS: "false", APP_BASE_URL: "http://lifecycle.invalid",
    DOCUMENSO_URL: doc.url, MYPAYLINK_DOCUMENSO_API_KEY: "standin", DOCUMENSO_WEBHOOK_SECRET: SECRET, CONTRACTOR_ONBOARDING_ESIGN_ENABLED: "true", PRIVATE_DOCUMENT_DIR: dir, PRIVATE_DOCUMENT_ENCRYPTION_KEY: crypto.randomBytes(32).toString("base64") });
  const sfx = crypto.randomBytes(3).toString("hex"), pw = `Pw-${sfx}-life`, A = crypto.randomUUID(), ownerId = crypto.randomUUID(), ownerMail = `owner-${sfx}@example.test`;
  await q(`INSERT INTO companies (id,name,legal_name,address,city,state,zip,subscription_status) VALUES ($1,$2,$2,'1 Main St','Springfield','IL','62701','active')`, [A, `ZZ LIFE ${sfx}`]);
  const t = (await q(`INSERT INTO tenants (name,slug,status) VALUES ($1,$1,'active') RETURNING id`, [`zz-life-${sfx}`]))[0].id; await q(`INSERT INTO tenant_companies (tenant_id,company_id,is_primary) VALUES ($1,$2,true)`, [t, A]);
  await q(`INSERT INTO users (id,username,password,role,company_id,is_active,email,email_verified_at) VALUES ($1,$2,$3,'tenant_owner',$4,true,$5,now())`, [ownerId, `zz_owner_${sfx}`, await bcrypt.hash(pw, 10), A, ownerMail]);
  await q(`INSERT INTO company_signing_authority (company_id,user_id,granted_by_user_id,grant_reason) VALUES ($1,$2,$2,'test signer')`, [A, ownerId]);
  let server: Awaited<ReturnType<typeof startTestServer>> | undefined;
  try {
    server = await startTestServer(url);
    const login = async (u: string) => { const d = new Device(server!.baseUrl); const r = await d.req("POST", "/api/auth/login", { username: u, password: pw }); await d.req("GET", "/api/auth/me"); return { d, r }; };
    const admin = (await login(`zz_owner_${sfx}`)).d;
    for (const [k, b] of [["contractor_agreement", { templateId: "101", countersignerRecipientId: "1", templateRecipientId: "2", enabled: true }], ["w9", { templateId: "102", templateRecipientId: "7", enabled: true }]] as const) {
      const r = await admin.req("PUT", `/api/contractor-onboarding/esign-templates/${k}`, b); if (r.status !== 200) throw new Error(`template ${k}: ${r.text}`); }
    const ready = await admin.req("GET", `/api/contractor-onboarding/company-readiness?companyId=${A}`); check("the company is ready", ready.body?.ready === true, ready.body?.items?.filter((i: any) => !i.ready));
    const sign = (d: any, who?: string) => { for (const r of d.recipients) if (!who || r.email === who) r.signingStatus = "SIGNED"; if (d.recipients.every((r: any) => r.signingStatus === "SIGNED")) d.status = "COMPLETED"; };
    const hook = async (id: string) => (await fetch(`${server!.baseUrl}/api/webhooks/documenso/onboarding`, { method: "POST", headers: { "content-type": "application/json", "x-documenso-secret": SECRET }, body: JSON.stringify({ event: "DOCUMENT_COMPLETED", payload: { id }, createdAt: new Date().toISOString() }) })).json() as any;
    const mail = (to: string) => sink.messages.filter((m: any) => m.rcpt.some((r: string) => r.toLowerCase().includes(to)));
    const docsOf = (to: string) => [...doc.docs.values()].filter((d) => d.recipients.some((r: any) => r.email === to));

    const lifecycle = async (label: string, email: string, start: () => Promise<{ workerId: string; onboardingId: string; delivery: any }>, bid: any, invoiceExpected: boolean) => {
      console.log(`\n— ${label} —`);
      const c = await start();
      check("one action sends the invitation, the W-9 and the agreement", ["invite", "w9", "contractor_agreement"].every((k) => (k === "invite" ? c.delivery?.invite : c.delivery?.documents?.[k])?.outcome === "sent") && mail(email).length === 1 && docsOf(email).length === 2, [c.delivery, mail(email).length, docsOf(email).length]);
      check("both documents bring the signer back to MyPayLink", docsOf(email).every((d) => d.redirect === "http://lifecycle.invalid/sign/onboarding-complete"), docsOf(email).map((d) => d.redirect));
      const token = decodeURIComponent(/token=([A-Za-z0-9_%-]+)/.exec(decodeMail(mail(email)[0].raw))![1]), username = `zz_${label.replace(/\W/g, "").slice(0, 12).toLowerCase()}_${sfx}`;
      let r = await new Device(server!.baseUrl).req("POST", "/api/account-invites/accept", { token, username, password: pw }); check("the contractor sets up their account from the email", r.status === 201, r.text);
      const { d: con, r: signIn } = await login(username); check("and can sign in", signIn.status === 200, signIn.text);
      const row = async () => (await admin.req("GET", "/api/contractor-onboarding")).body?.find((x: any) => x.onboardingId === c.onboardingId);
      check("the administrator sees the email verified", (await row())?.emailVerified === true, await row());
      const early = await con.req("POST", `/api/job-posts/${job}/bids`, { scopeAndDeliverables: "Too early", ...bid });
      check("no proposal can be submitted before onboarding is approved", early.status >= 400, early.status);
      for (const d of docsOf(email)) { sign(d); const h = await hook(d.id); if (h.outcome !== "completed") check("signed document verified and stored", false, h); }
      for (const side of ["front", "back"]) { const f = new FormData(); f.append("file", new Blob([Buffer.from("%PDF-1.7\nid\n%%EOF")], { type: "application/pdf" }), "id.pdf");
        const res = await fetch(`${server!.baseUrl}/api/my-onboarding/government-id/${side}`, { method: "POST", body: f, headers: { cookie: [...con.jar].map(([k, v]) => `${k}=${v}`).join("; "), "x-csrf-token": decodeURIComponent(con.jar.get("csrf_token")!) } }); if (res.status !== 201) check(`ID ${side} uploaded`, false, await res.text()); }
      r = await con.req("PUT", "/api/my-onboarding/emergency-contact", { name: "Pat Kin", relationship: "Sibling", phone: "555 555 0111" }); check("the contractor finishes everything alone", r.status === 200 && (await row())?.steps.every((s: any) => s.key === "admin_review" || ["submitted", "completed"].includes(s.status)), (await row())?.steps);
      check("signed copies and ID are archived privately", (await q(`SELECT count(*)::int n FROM private_personnel_documents WHERE worker_id=$1`, [c.workerId]))[0].n >= 4);
      check("the administrator is told once", (await q(`SELECT 1 FROM notifications WHERE user_id=$1 AND type='contractor_onboarding_ready' AND message LIKE $2`, [ownerId, `%${label.split(" ")[0]}%`])).length === 1);
      r = await admin.req("POST", `/api/contractor-onboarding/${c.onboardingId}/review`, { decision: "approve", confirmIdVerified: true, confirmW9Reviewed: true, confirmationPhrase: "APPROVE ONBOARDING", note: "Checked", currentPassword: pw });
      check("approval activates the contractor", r.status === 200 && (await q(`SELECT is_active FROM workers WHERE id=$1`, [c.workerId]))[0].is_active === true, r.text);

      const work = (await login(username)).d; r = await work.req("GET", "/api/job-posts/available"); check("the contractor sees the Job Board", r.status === 200 && r.text.includes(job), r.text.slice(0, 200));
      const b = await work.req("POST", `/api/job-posts/${job}/bids`, { scopeAndDeliverables: `Work by ${label}`, ...bid }), bidId = b.body?.id ?? b.body?.bid?.id; r = await work.req("POST", `/api/contractor-job-bids/${bidId}/submit`, {});
      check("submits a proposal", r.status === 200, [b.text, r.text]);
      r = await admin.req("POST", `/api/contractor-job-bids/${bidId}/award`, {}, { key: `life-${bidId}` }); const con1 = (await q(`SELECT * FROM contractor_contracts WHERE contractor_id=$1`, [c.workerId]));
      check("one approval creates the contract and sends it to both signers", r.status < 300 && r.body?.contractPhase?.sent === true && con1.length === 1 && con1[0].status === "sent" && docsOf(email).length === 3, [r.status, r.text.slice(0, 300), con1[0]?.status]);
      const env = docsOf(email)[2]; sign(env, email); sign(env, ownerMail); r = await admin.req("POST", `/api/contractor-contracts/${con1[0].id}/reconcile-signing`, {});
      const after = (await q(`SELECT status FROM contractor_contracts WHERE id=$1`, [con1[0].id]))[0], inv = await q(`SELECT amount, status FROM contractor_invoices WHERE contract_id=$1`, [con1[0].id]);
      check("both signatures make it fully executed", after.status === "active", [after, r.text.slice(0, 200)]);
      check(invoiceExpected ? "one invoice waits for approval" : "hourly work is not invoiced before hours are approved", invoiceExpected ? inv.length === 1 && Number(inv[0].amount) === 80 && inv[0].status === "submitted" : inv.length === 0, inv);
      check("nothing was paid", (await q(`SELECT 1 FROM contractor_payments p JOIN contractor_invoices i ON i.id=p.invoice_id WHERE i.contract_id=$1`, [con1[0].id])).length === 0);
    };

    const p = await admin.req("POST", "/api/job-posts", { companyId: A, workerClassification: "contractor", opportunityType: "project", scheduleType: "one_time", title: "Lifecycle job", summary: "s", scopeOfWork: "Scope", compensationType: "fixed_bid", compensationMin: 10, compensationMax: 500, paymentTerms: "Net 15", numberOfOpenings: 9 });
    const job = (p.body?.id ?? p.body?.post?.id) as string; await admin.req("POST", `/api/job-posts/${job}/publish`, {});
    const fixed = { proposedAmount: "80.00", rateType: "fixed", estimatedHours: 4 }, hourly = { rateType: "hourly", hourlyRate: "17.00", estimatedHours: 2 };
    const e1 = `nia-${sfx}@example.test`, e2 = `hal-${sfx}@example.test`, e3 = `exa-${sfx}@example.test`;
    await lifecycle("Nia New", e1, async () => (await admin.req("POST", "/api/contractor-onboarding", { companyId: A, firstName: "Nia", lastName: "New", email: e1 })).body, fixed, true);
    await lifecycle("Hal Hourly", e2, async () => { const r = (await admin.req("POST", "/api/workers", { companyId: A, firstName: "Hal", lastName: "Hourly", email: e2, workerType: "contractor", workerGroup: "1099_contractor", contractorType: "hourly", status: "active", payRate: "17.00" })).body;
      return { workerId: r.id, onboardingId: r.contractorOnboarding?.onboardingId, delivery: r.contractorOnboarding?.delivery }; }, hourly, false);
    const exId = crypto.randomUUID(); await q(`INSERT INTO workers (id,company_id,first_name,last_name,email,worker_type,worker_group,contractor_type,status,is_active,employee_number) VALUES ($1,$2,'Exa','Existing',$3,'contractor','1099_contractor','invoice','active',true,$4)`, [exId, A, e3, String(9000 + Math.floor(Math.random() * 900))]);
    await lifecycle("Exa Existing", e3, async () => { const r = (await admin.req("POST", `/api/workers/${exId}/contractor-onboarding/start`, {})).body; return { workerId: exId, onboardingId: r.onboardingId, delivery: r.delivery }; }, fixed, true);
    check("no second worker was created for the existing person", (await q(`SELECT 1 FROM workers WHERE lower(email)=$1`, [e3])).length === 1);
    check("every message went to a test address", sink.messages.every((m: any) => m.rcpt.every((x: string) => /@example\.test/i.test(x))));
  } finally { await server?.stop(); await sink.close(); await doc.close(); await pool.end(); fs.rmSync(dir, { recursive: true, force: true }); }
}
main().catch((e) => { failed++; console.error(e); }).finally(() => { console.log(`\ncontractor lifecycle DB: ${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); });
