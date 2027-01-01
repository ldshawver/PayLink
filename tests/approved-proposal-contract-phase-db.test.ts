/**
 * Approved proposal → contract → signatures → invoice, over the real server, a
 * DISPOSABLE database at the current schema and an in-test Documenso stand-in.
 * No real email or document can leave. Skips (exit 0) without TEST_DATABASE_URL.
 */
import crypto from "node:crypto";
import http from "node:http";
import bcrypt from "bcrypt";
import { Pool } from "pg";
import { startTestServer } from "../scripts/cross-tenant-negative-tests/server-harness";
import { runJobBoardMaintenance } from "../server/job-board/service";
import { describeWorkflow, ensureContractForProposal, inTransaction } from "../server/contractor-marketplace/contract-phase";

const FORBIDDEN = [/staging/i, /production/i, /apppaylink/i, /paylinkapp/i];
let passed = 0, failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) { passed++; console.log(`  ✓  ${name}`); } else { failed++; console.error(`  ✗  ${name} — ${JSON.stringify(detail)?.slice(0, 500)}`); }
};

class Device {
  jar = new Map<string, string>();
  constructor(public base: string) {}
  async req(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
    const headers: Record<string, string> = { ...extra };
    if (this.jar.size) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
    if (body !== undefined) headers["content-type"] = "application/json";
    const csrf = this.jar.get("csrf_token");
    if (csrf && method !== "GET") headers["x-csrf-token"] = decodeURIComponent(csrf);
    const res = await fetch(this.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
    for (const c of res.headers.getSetCookie()) { const [p] = c.split(";"); const i = p.indexOf("="), k = p.slice(0, i).trim(), v = p.slice(i + 1).trim(); if (v) this.jar.set(k, v); else this.jar.delete(k); }
    const text = await res.text(); let json: any; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, body: json, text };
  }
}

type Mode = "ok" | "create_fails" | "distribute_fails";
/** Envelope API stand-in: create (multipart), distribute, get, delete, item download. */
async function startStandIn() {
  const docs = new Map<string, any>(); let mode: Mode = "ok", n = 0; const distributed: string[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []; req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8"), p = (req.url || "").replace(/^\/api\/v2(-beta)?/, "");
      const send = (s: number, j: unknown) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(j)); };
      if (p === "/envelope/create") {
        if (mode === "create_fails") return send(500, { message: "unavailable" });
        const payload = JSON.parse(/name="payload"\r\n\r\n([\s\S]*?)\r\n--/.exec(raw)![1]); const id = `env_${++n}`;
        docs.set(id, { id, status: "DRAFT", externalId: payload.externalId, recipients: payload.recipients.map((r: any, i: number) => ({ id: n * 10 + i, email: r.email, name: r.name, order: r.signingOrder, token: `tok${n}x${i}`, signingStatus: "NOT_SIGNED" })), envelopeItems: [{ id: `item_${n}` }] });
        return send(200, { id, recipients: docs.get(id).recipients });
      }
      if (p === "/envelope/distribute") {
        const d = docs.get(JSON.parse(raw).envelopeId);
        if (mode === "distribute_fails") return send(502, { message: "lost" });
        d.status = "PENDING"; distributed.push(d.id); return send(200, { status: "PENDING", recipients: d.recipients });
      }
      if (p === "/envelope/delete") { docs.get(JSON.parse(raw).envelopeId).status = "DELETED"; return send(200, {}); }
      const m = /^\/envelope\/([^/]+)$/.exec(p); if (m && docs.has(m[1])) return send(200, docs.get(m[1]));
      if (/^\/envelope\/item\/.+\/download$/.test(p)) { res.writeHead(200, { "content-type": "application/pdf" }); return res.end("%PDF-1.4\n%%EOF"); }
      return send(404, { message: "not found" });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as any).port}`, docs, distributed, setMode: (m: Mode) => { mode = m; }, close: () => new Promise<void>((r) => server.close(() => r())) };
}

async function main() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) { console.log("TEST_DATABASE_URL not set — skipping contract phase DB tests (0 run)."); return; }
  if (FORBIDDEN.some((p) => p.test(url))) throw new Error("TEST_DATABASE_URL looks like staging/production. Refusing.");
  const pool = new Pool({ connectionString: url, max: 4 });
  const q = async (s: string, a: unknown[] = []) => (await pool.query(s, a)).rows as any[];

  console.log("describeWorkflow");
  const base = { proposalStatus: "approved", contract: null, signers: [], invoice: null, sendError: null, blockers: [], workerActive: true, admin: true };
  const k = (status: string) => ({ id: "c", status });
  check("approved without a contract is the administrator's task, never the contractor's", describeWorkflow(base).responsible === "administrator" && describeWorkflow(base).stage === "Contract");
  check("an inactive contractor's approved proposal is not offered a contract", describeWorkflow({ ...base, workerActive: false }).stage === "Closed");
  check("a contractor is not shown company setup details", !/signs for/.test(describeWorkflow({ ...base, contract: k("draft"), admin: false, blockers: [{ code: "x", message: "Choose who signs for X" }] }).action));
  check("sent: contractor first, then company signer", describeWorkflow({ ...base, contract: k("sent"), signers: [{ role: "contractor", status: "sent", name: "C" }, { role: "company_rep", status: "sent", name: "O" }] }).responsible === "contractor"
    && describeWorkflow({ ...base, contract: k("partially_signed"), signers: [{ role: "contractor", status: "signed" }, { role: "company_rep", status: "sent", name: "O" }] }).responsible === "company_signer");
  check("declined goes to the administrator", describeWorkflow({ ...base, contract: k("sent"), signers: [{ role: "contractor", status: "declined", name: "C" }] }).responsible === "administrator");
  check("paid is complete", describeWorkflow({ ...base, contract: k("active"), invoice: { status: "paid" } }).stage === "Complete");

  const doc = await startStandIn();
  for (const key of ["SMTP_HOST", "SMTP_USER", "SMTP_PASS", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "OPENAI_API_KEY", "XAI_API_KEY", "MYPAYLINK_DOCUMENSO_BASE_URL", "DOCUMENSO_BASE_URL", "DOCUMENSO_API_KEY", "MYPAYLINK_DOCUMENSO_ENABLED", "DOCUMENSO_ENABLED"]) delete process.env[key];
  Object.assign(process.env, { DOCUMENSO_URL: doc.url, MYPAYLINK_DOCUMENSO_API_KEY: "standin", DOCUMENSO_WEBHOOK_SECRET: "standin-secret", APP_BASE_URL: "http://contract-phase.invalid" });
  const sfx = crypto.randomBytes(3).toString("hex"), pw = `Pw-${sfx}-phase`, hash = await bcrypt.hash(pw, 10);
  const tenant = async (n: string) => (await q(`INSERT INTO tenants (name, slug, status) VALUES ($1,$1,'active') RETURNING id`, [`zz-phase-${n}-${sfx}`]))[0].id;
  const company = async (n: string, t: string) => { const id = crypto.randomUUID(); await q(`INSERT INTO companies (id,name,subscription_status) VALUES ($1,$2,'active')`, [id, `ZZ Phase ${n} ${sfx}`]); await q(`INSERT INTO tenant_companies (tenant_id,company_id,is_primary) VALUES ($1,$2,true)`, [t, id]); return id; };
  const user = async (n: string, role: string, c: string, w: string | null = null) => { const id = crypto.randomUUID(); await q(`INSERT INTO users (id,username,password,role,company_id,worker_id,is_active,email) VALUES ($1,$2,$3,$4,$5,$6,true,$7)`, [id, `zz_${n}_${sfx}`, hash, role, c, w, `${n}-${sfx}@sink.invalid`]); return id; };
  const worker = async (n: string, c: string) => { const id = crypto.randomUUID(); await q(`INSERT INTO workers (id,company_id,first_name,last_name,worker_type,worker_group,contractor_type,status,is_active,employee_number,email) VALUES ($1,$2,$3,'Phase','contractor','1099_contractor','invoice','active',true,$4,$5)`, [id, c, n, String(9000 + Math.floor(Math.random() * 900)), `${n.toLowerCase()}-${sfx}@sink.invalid`]); await q(`INSERT INTO contractor_gate_legacy_exemptions (worker_id,company_id,source) VALUES ($1,$2,'test')`, [id, c]); return id; };
  const coA = await company("A", await tenant("a")), coB = await company("B", await tenant("b"));
  const wid = await worker("Cam", coA), adminId = await user("admin", "admin", coA), ownerId = await user("owner", "manager", coA);
  await user("con", "contractor", coA, wid); const foreignId = await user("foreign", "admin", coB);
  let server: Awaited<ReturnType<typeof startTestServer>> | undefined;
  try {
    server = await startTestServer(url);
    const login = async (n: string) => { const d = new Device(server!.baseUrl); const r = await d.req("POST", "/api/auth/login", { username: `zz_${n}_${sfx}`, password: pw }); if (r.status !== 200) throw new Error(`login ${n}: ${r.status} ${r.text}`); await d.req("GET", "/api/auth/me"); return d; };
    const admin = await login("admin"), con = await login("con"), foreign = await login("foreign");
    const submit = async (title: string, bid: Record<string, unknown> = { proposedAmount: "80.00", rateType: "fixed", estimatedHours: 4 }) => {
      const p = await admin.req("POST", "/api/job-posts", { companyId: coA, workerClassification: "contractor", opportunityType: "project", scheduleType: "one_time", title, summary: "s", scopeOfWork: "Posted scope", compensationType: "fixed_bid", compensationMin: 50, compensationMax: 500, paymentTerms: "Net 15", numberOfOpenings: 1 });
      const pid = p.body?.id ?? p.body?.post?.id; await admin.req("POST", `/api/job-posts/${pid}/publish`, {});
      const b = await con.req("POST", `/api/job-posts/${pid}/bids`, { scopeAndDeliverables: `Scope of ${title}`, exclusions: "No ladders", ...bid }); const id = b.body?.id ?? b.body?.bid?.id;
      const s = await con.req("POST", `/api/contractor-job-bids/${id}/submit`, {});
      if (s.status !== 200) throw new Error(`submit ${title}: ${p.status} ${p.text} | ${b.status} ${b.text} | ${s.status} ${s.text}`);
      return id as string;
    };
    const award = (d: Device, bid: string, key: string) => d.req("POST", `/api/contractor-job-bids/${bid}/award`, {}, { "Idempotency-Key": key + sfx });
    const proposalOf = async (bid: string) => (await q(`SELECT * FROM contractor_proposals WHERE job_bid_id=$1`, [bid]))[0];
    const contractsOf = (pid: string) => q(`SELECT * FROM contractor_contracts WHERE proposal_id=$1`, [pid]);
    const mine = async (d: Device, path: string, id: string) => ((await d.req("GET", path)).body as any[]).find((x) => x.id === id);

    console.log("approval without a company signer");
    const b1 = await submit("Fire caulking");
    let r = await award(foreign, b1, "x"); check("another tenant's administrator cannot approve it", [403, 404].includes(r.status) && !(await proposalOf(b1)), r.status);
    const two = await Promise.all([award(admin, b1, "k1"), award(admin, b1, "k1")]);
    const p1 = await proposalOf(b1); let cs = await contractsOf(p1.id); const c1 = cs[0];
    check("approving (twice at once) gives one approved proposal and one contract", two.every((x) => x.status < 300) && p1.status === "approved" && cs.length === 1, two.map((x) => [x.status, x.text]));
    check("the contract keeps the proposal, company, contractor, price, scope, terms and exclusions", c1.company_id === coA && c1.contractor_id === wid && Number(c1.total_value) === 80 && c1.scope_of_work === "Scope of Fire caulking" && c1.payment_terms === "Net 15" && /No ladders/.test(c1.special_terms), c1);
    const bidRow = (await q(`SELECT status, converted_contract_id FROM contractor_job_bids WHERE id=$1`, [b1]))[0];
    check("the submission is linked to the contract at once", bidRow.status === "converted_to_contract" && bidRow.converted_contract_id === c1.id, bidRow);
    check("nothing is sent, and the response names the missing signer", two[0].body.contractPhase.sent === false && /Choose who signs for ZZ Phase A/.test(two[0].body.contractPhase.message) && doc.docs.size === 0, two[0].body.contractPhase);
    check("the administrator is notified of the task", (await q(`SELECT 1 FROM contractor_notifications WHERE company_id=$1 AND notification_type='contract_needs_setup' AND user_id=$2`, [coA, adminId])).length >= 1);
    let a = await mine(admin, "/api/contractor-proposals?lifecycleGroup=all", p1.id), c = await mine(con, "/api/contractor-proposals?lifecycleGroup=all", p1.id);
    check("Hub: stage Contract, administrator acts next, contract linked", a.workflow.stage === "Contract" && a.workflow.responsible === "administrator" && a.workflow.contractId === c1.id, a.workflow);
    check("contractor: read-only approved proposal, linked contract, company acts next, no setup details", c.status === "approved" && c.workflow.contractId === c1.id && c.workflow.responsible === "administrator" && !/signs for/.test(c.workflow.action), c?.workflow);
    r = await con.req("PATCH", `/api/contractor-proposals/${p1.id}`, { amount: "900" }); check("the contractor cannot change the approved proposal", r.status === 400 && Number((await proposalOf(b1)).amount) === 80, r.status);
    r = await admin.req("POST", `/api/contractor-contracts/${c1.id}/send-for-signature`, {}); check("pressing Send says exactly what is missing", r.status === 400 && /Choose who signs/.test(r.body.message), r.text);

    console.log("signing authority is per company");
    await q(`INSERT INTO company_signing_authority (company_id,user_id,granted_by_user_id,grant_reason) VALUES ($1,$2,$2,'test signer')`, [coB, foreignId]);
    r = await admin.req("POST", `/api/contractor-proposals/${p1.id}/repair-contract`, {}); check("another company's signer is never used", r.body.contractPhase.sent === false && doc.docs.size === 0, r.body.contractPhase);
    await q(`INSERT INTO company_signing_authority (company_id,user_id,granted_by_user_id,grant_reason) VALUES ($1,$2,$2,'test signer')`, [coA, ownerId]);

    console.log("failed delivery and retry");
    doc.setMode("create_fails"); r = await admin.req("POST", `/api/contractor-contracts/${c1.id}/send-for-signature`, {});
    a = await mine(admin, "/api/contractor-contracts", c1.id);
    check("a failed send keeps the draft and shows a retry", r.status === 500 && a.status === "draft" && /Sending failed/.test(a.workflow.action) && a.workflow.responsible === "administrator", [r.status, a.workflow]);
    doc.setMode("distribute_fails"); await admin.req("POST", `/api/contractor-contracts/${c1.id}/send-for-signature`, {});
    check("an undelivered document is withdrawn", [...doc.docs.values()].every((d) => d.status === "DELETED") && doc.docs.size === 1, [...doc.docs.values()]);
    doc.setMode("ok");
    const sends = await Promise.all([1, 2, 3].map(() => admin.req("POST", `/api/contractor-contracts/${c1.id}/send-for-signature`, {})));
    const live = [...doc.docs.values()].filter((d) => d.status === "PENDING");
    check("retrying three times at once sends one request", live.length === 1 && doc.distributed.length === 1 && sends.some((x) => x.status === 200), [sends.map((x) => [x.status, x.text.slice(0, 120)]), doc.distributed]);
    check("one request each: contractor first, then the authorized company signer", live[0].recipients.map((x: any) => x.email).join() === `cam-${sfx}@sink.invalid,owner-${sfx}@sink.invalid`, live[0].recipients);
    a = await mine(admin, "/api/contractor-contracts", c1.id); c = await mine(con, "/api/contractor-job-bids/mine", b1);
    check("the next action moves to the contractor in both views", a.workflow.responsible === "contractor" && c.workflow.responsible === "contractor" && /Sign the contract/.test(c.workflow.action), [a.workflow, c.workflow]);

    console.log("signatures, invoice, no automatic payment");
    const env = live[0], token = () => q(`SELECT id, role, status, signing_token_hash FROM contract_signers WHERE contract_id=$1 ORDER BY "order"`, [c1.id]);
    env.recipients[0].signingStatus = "SIGNED"; await admin.req("POST", `/api/contractor-contracts/${c1.id}/reconcile-signing`, {});
    a = await mine(admin, "/api/contractor-contracts", c1.id); check("after the contractor signs, the company signer is next", a.status === "partially_signed" && a.workflow.responsible === "company_signer", [a.status, a.workflow, await token()]);
    env.recipients[1].signingStatus = "SIGNED"; env.status = "COMPLETED";
    await Promise.all([admin.req("POST", `/api/contractor-contracts/${c1.id}/reconcile-signing`, {}), con.req("GET", `/api/contractor-contracts/${c1.id}`)]); await admin.req("POST", `/api/contractor-contracts/${c1.id}/reconcile-signing`, {});
    const done = (await contractsOf(p1.id))[0]; let inv = await q(`SELECT * FROM contractor_invoices WHERE contract_id=$1`, [c1.id]);
    check("both signed: contract active with its completion time", done.status === "active" && !!done.fully_signed_at, done.status);
    check("the signed agreement is archived", (await q(`SELECT 1 FROM dam_documents WHERE contract_id=$1 OR (linked_entity_id=$1)`, [c1.id])).length >= 1);
    check("one invoice for the agreed amount, awaiting approval", inv.length === 1 && Number(inv[0].amount) === 80 && inv[0].status === "submitted", inv);
    r = await admin.req("POST", `/api/contractor-invoices/${inv[0].id}/approve`, {}); inv = await q(`SELECT * FROM contractor_invoices WHERE contract_id=$1`, [c1.id]);
    check("the administrator approves it; nothing is paid automatically", r.status === 200 && inv[0].status === "approved" && (await q(`SELECT 1 FROM contractor_payments WHERE invoice_id=$1`, [inv[0].id])).length === 0, [r.status, r.text]);
    r = await award(admin, b1, "k1"); check("repeating the approval after signing changes nothing", r.status === 200 && (await contractsOf(p1.id)).length === 1 && doc.distributed.length === 1, r.text);

    console.log("fully configured: approval sends at once");
    const b2 = await submit("Hourly work", { rateType: "hourly", hourlyRate: "17.00", estimatedHours: 2 }); r = await award(admin, b2, "k2"); const p2 = await proposalOf(b2), c2 = (await contractsOf(p2.id))[0];
    check("approval alone sends the contract to both signers", r.body.contractPhase.sent === true && c2.status === "sent" && doc.distributed.length === 2, r.body.contractPhase);
    check("the contract states the agreed hourly rate", /17\.00 USD per approved hour/.test(c2.special_terms), c2.special_terms);

    console.log("Hub proposal (no job posting)");
    const hub = async (status: string) => (await q(`INSERT INTO contractor_proposals (company_id,contractor_id,proposal_number,title,scope_of_work,issue_date,amount,status) VALUES ($1,$2,$3,'Hub work','Scope','2027-01-01',60,$4) RETURNING *`, [coA, wid, `CP-${crypto.randomBytes(3).toString("hex")}`, status]))[0];
    const h = await hub("submitted"); const acc = await Promise.all([admin.req("POST", `/api/contractor-proposals/${h.id}/accept`, {}), admin.req("POST", `/api/contractor-proposals/${h.id}/accept`, {})]);
    check("accepting twice at once: one approval, one contract, one request", acc.filter((x) => x.status === 200).length === 1 && (await contractsOf(h.id)).length === 1 && doc.distributed.length === 3, acc.map((x) => [x.status, x.text.slice(0, 200)]));
    await q(`CREATE FUNCTION zz_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'simulated'; END $$`); await q(`CREATE TRIGGER zz_fail BEFORE INSERT ON contractor_contracts FOR EACH ROW EXECUTE FUNCTION zz_fail()`);
    const h2 = await hub("submitted"); r = await admin.req("POST", `/api/contractor-proposals/${h2.id}/accept`, {});
    check("if the contract cannot be created, the approval is not half-done", r.status === 500 && /Nothing changed/.test(r.body.message) && (await q(`SELECT status FROM contractor_proposals WHERE id=$1`, [h2.id]))[0].status === "submitted", r.text);
    await q(`DROP TRIGGER zz_fail ON contractor_contracts`); r = await admin.req("POST", `/api/contractor-proposals/${h2.id}/accept`, {}); check("trying again succeeds", r.status === 200 && (await contractsOf(h2.id)).length === 1, r.text);
    r = await foreign.req("POST", `/api/contractor-proposals/${h2.id}/repair-contract`, {}); check("cross-tenant repair is refused", r.status === 403 || r.status === 404, r.status);
    const fc = await foreign.req("GET", "/api/contractor-contracts"); check("another tenant sees none of these contracts", !fc.text.includes(c1.id) && (await foreign.req("GET", `/api/contractor-contracts/${c1.id}`)).status === 403);

    console.log("recovery of earlier approvals");
    const strand = async (bid: string, edited = false) => { // exactly what an award used to leave behind
      await award(admin, bid, "s" + bid); const p = await proposalOf(bid);
      await q(`DELETE FROM contract_signers WHERE contract_id=$1`, [p.converted_to_contract_id]); await q(`UPDATE contractor_job_bids SET status='converted_to_proposal', converted_contract_id=NULL WHERE id=$1`, [bid]);
      await q(`UPDATE contractor_proposals SET status='draft', converted_to_contract_id=NULL, submitted_at=NULL, reviewed_at=NULL, archived_to_documents_at=NULL, updated_at=created_at${edited ? " + interval '1 minute'" : ""} WHERE id=$1`, [p.id]);
      await q(`DELETE FROM contractor_contracts WHERE proposal_id=$1`, [p.id]); await q(`DELETE FROM proposal_approval_events WHERE proposal_id=$1 AND event_type<>'created'`, [p.id]); return p.id as string;
    };
    const s1 = await strand(await submit("Stranded")), s2 = await strand(await submit("Stranded, edited since"), true);
    const old = await hub("approved"); await q(`UPDATE workers SET status='active' WHERE id=$1`, [wid]);
    const sentBefore = doc.distributed.length;
    await Promise.all([runJobBoardMaintenance(pool), runJobBoardMaintenance(pool)]); await runJobBoardMaintenance(pool);
    const rec = (await q(`SELECT * FROM contractor_proposals WHERE id=$1`, [s1]))[0], rc = await contractsOf(s1);
    check("a stranded award becomes approved with one contract, same price, same approver", rec.status === "approved" && rc.length === 1 && Number(rc[0].total_value) === 80 && rec.reviewed_by_user_id === adminId, [rec.status, rc.length]);
    check("its submission is linked to the contract", (await q(`SELECT status FROM contractor_job_bids WHERE converted_proposal_id=$1`, [s1]))[0].status === "converted_to_contract");
    check("recovery sends nothing by itself", doc.distributed.length === sentBefore);
    check("a proposal someone edited since is left alone", (await q(`SELECT status FROM contractor_proposals WHERE id=$1`, [s2]))[0].status === "draft" && !(await contractsOf(s2)).length);
    await q(`UPDATE workers SET status='terminated' WHERE id=$1`, [wid]);
    r = await admin.req("POST", "/api/contractor-hub/repair-proposal-contracts", {}); check("bulk repair never makes a contract for an inactive contractor", r.status === 200 && !(await contractsOf(old.id)).length, r.text);
    await q(`UPDATE workers SET status='active' WHERE id=$1`, [wid]);
    r = await admin.req("POST", "/api/contractor-hub/repair-proposal-contracts", {}); check("bulk repair creates the missing contract once", (await contractsOf(old.id)).length === 1, r.text);
    const again = await inTransaction(pool, (cl) => ensureContractForProposal(cl, old.id, { actorUserId: adminId })); check("asking again returns the same contract", again.created === false && again.contract.id === (await contractsOf(old.id))[0].id);
  } finally {
    await server?.stop(); await doc.close(); await pool.end();
  }
}
main().catch((e) => { failed++; console.error(e); }).finally(() => { console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); });
