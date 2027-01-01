/**
 * Cross-company contractor workflow — real-Postgres end-to-end with SYNTHETIC data.
 *
 * Scenario (synthetic equivalents of production records, no real names/data):
 *   Tenant T1: "Inc" (contractor's primary company) and "Properties" (posts + pays).
 *   Tenant T2: "Outside" (isolation).
 *   An hourly contractor ("Kyle-equivalent") and an invoice contractor, both of
 *   Inc, discover an UNRESTRICTED Properties posting "Fill 1 & 2 oz Facial Tonic
 *   Bottles (synthetic)", ask a question, download the posting attachment,
 *   submit and negotiate bids, get awarded, sign (simulated verified signing),
 *   get invoiced by Properties, and Properties records a simulated CHECK payment.
 *   Totals and 1099 summaries land under Properties only.
 *
 * Drives the service SQL the routes run (job board service, onboarding gate,
 * agreement invoices, payer totals, storage 1099 summaries). Contract signing
 * itself (Documenso) is simulated by setting the stored signed state the
 * verified flow writes; payments are inserted exactly as the record-payment
 * route does. No email/SMS is sent.
 *
 * SAFETY: requires TEST_DATABASE_URL to a DISPOSABLE database with the app
 * schema (drizzle-kit push) and migrations 0029, 0047, 0048, 0049 applied.
 * Refuses staging/production-shaped names, removes its fixtures in finally.
 * Skips (exit 0) when TEST_DATABASE_URL is unset.
 */
import { Pool } from "pg";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const FORBIDDEN = [/staging/i, /production/i, /^prod$/i, /apppaylinkstaging/i, /apppaylinkmain/i, /^paylinkapp$/i];

async function main() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) { console.log("SKIP: TEST_DATABASE_URL not set — cross-company workflow DB test not run (this is not a failure)."); process.exit(0); }
  const parsed = new URL(url);
  const dbName = parsed.pathname.replace(/^\//, "");
  for (const p of FORBIDDEN) if (p.test(dbName) || p.test(parsed.hostname)) throw new Error("Refusing to run against a staging/production-shaped database.");
  if (process.env.DATABASE_URL && process.env.DATABASE_URL === url) throw new Error("TEST_DATABASE_URL equals this process's DATABASE_URL.");
  // server/db (used by the gate + storage) must point at the disposable database.
  process.env.DATABASE_URL = url;

  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), "xco-store-"));
  process.env.PRIVATE_STORAGE_DIR = storeDir;
  const svc = await import("../server/job-board/service");
  const gate = await import("../server/contractor-onboarding/gate");
  const ai = await import("../server/contractor-marketplace/agreement-invoice");
  const totals = await import("../server/contractor-marketplace/payer-totals");
  const { storage } = await import("../server/storage");
  const { db } = await import("../server/db");

  const pool = new Pool({ connectionString: url, max: 10 });
  assert.equal((await pool.query("SELECT current_database() d")).rows[0].d, dbName);

  let pass = 0, fail = 0;
  const ok = (n: string, c: unknown) => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.error(`  ✗ ${n}`); } };
  const okR = (n: string, r: { ok: boolean; status: number; message?: string }, status: number) =>
    ok(`${n} (${r.status}${r.ok ? "" : ": " + r.message})`, r.status === status);

  const sfx = crypto.randomBytes(4).toString("hex");
  const id = () => crypto.randomUUID();
  const co = { inc: id(), props: id(), outside: id() };
  const w = { kyle: id(), inv: id(), rival: id(), outsider: id(), emp: id(), late: id() };
  const u = { adminProps: id(), adminInc: id(), adminOutside: id(), kyle: id(), inv: id(), rival: id(), outsider: id(), emp: id(), late: id() };
  let t1 = "", t2 = "";
  const deps = {
    pool,
    tenantGate: async () => ({ allowed: true }),
    tenantIdForCompany: async (cid: string) => (await pool.query(`SELECT tenant_id FROM tenant_companies WHERE company_id = $1 LIMIT 1`, [cid])).rows[0]?.tenant_id ?? null,
  };
  const admin = (userId: string, company: string) => ({ userId, worker: null, canManageCompany: async (cid: string) => cid === company });
  const ctr = (userId: string, workerId: string, company: string, group: string, workerType = "contractor", status = "active") =>
    ({ userId, canManageCompany: async () => false, worker: { workerId, companyId: company, workerType, workerGroup: group, status } });
  const ADMIN_P = admin(u.adminProps, co.props), ADMIN_I = admin(u.adminInc, co.inc), ADMIN_O = admin(u.adminOutside, co.outside);
  const KYLE = ctr(u.kyle, w.kyle, co.inc, "hourly_contractor");
  const INV = ctr(u.inv, w.inv, co.inc, "invoiced_contractor");
  const RIVAL = ctr(u.rival, w.rival, co.props, "invoiced_contractor");
  const OUTSIDER = ctr(u.outsider, w.outsider, co.outside, "invoiced_contractor");
  const EMP = ctr(u.emp, w.emp, co.inc, "hourly_employee", "employee");
  const LATE = ctr(u.late, w.late, co.inc, "invoiced_contractor");
  const year = new Date().getUTCFullYear();

  try {
    for (const f of ["0049_cross_company_contractor_workflow.sql"]) {
      const sqlText = fs.readFileSync(`migrations/${f}`, "utf8").split("\n").filter((l) => !l.startsWith("\\")).join("\n");
      ok(`${f} re-applies cleanly`, await pool.query(sqlText).then(() => true).catch((e) => { console.error(e.message); return false; }));
    }

    // ── Fixtures ──────────────────────────────────────────────────────────────
    for (const [cid, label] of [[co.inc, "Inc"], [co.props, "Properties"], [co.outside, "Outside"]] as const) {
      await pool.query(`INSERT INTO companies (id, name, subscription_status) VALUES ($1,$2,'active')`, [cid, `ZZ XCo ${label} ${sfx}`]);
    }
    t1 = (await pool.query(`INSERT INTO tenants (name, slug, status) VALUES ($1,$1,'active') RETURNING id`, [`zz-xco-t1-${sfx}`])).rows[0].id;
    t2 = (await pool.query(`INSERT INTO tenants (name, slug, status) VALUES ($1,$1,'active') RETURNING id`, [`zz-xco-t2-${sfx}`])).rows[0].id;
    await pool.query(`INSERT INTO tenant_companies (tenant_id, company_id, is_primary) VALUES ($1,$2,true),($1,$3,false),($4,$5,true)`, [t1, co.inc, co.props, t2, co.outside]);
    const worker = (wid: string, cid: string, type: string, group: string, status = "active") =>
      pool.query(`INSERT INTO workers (id, company_id, first_name, last_name, worker_type, worker_group, status) VALUES ($1,$2,'ZZ',$3,$4,$5,$6)`, [wid, cid, `XCo${sfx}`, type, group, status]);
    await worker(w.kyle, co.inc, "contractor", "hourly_contractor");
    await worker(w.inv, co.inc, "contractor", "invoiced_contractor");
    await worker(w.rival, co.props, "contractor", "invoiced_contractor");
    await worker(w.outsider, co.outside, "contractor", "invoiced_contractor");
    await worker(w.emp, co.inc, "employee", "hourly_employee");
    const user = (uid: string, cid: string, role: string, wid: string | null) =>
      pool.query(`INSERT INTO users (id, username, password, role, company_id, worker_id) VALUES ($1,$2,'x',$3,$4,$5)`, [uid, `zz_xco_${uid.slice(0, 8)}`, role, cid, wid]);
    await user(u.adminProps, co.props, "admin", null);
    await user(u.adminInc, co.inc, "admin", null);
    await user(u.adminOutside, co.outside, "admin", null);
    await user(u.kyle, co.inc, "contractor", w.kyle);
    await user(u.inv, co.inc, "contractor", w.inv);
    await user(u.rival, co.props, "contractor", w.rival);
    await user(u.outsider, co.outside, "contractor", w.outsider);
    await user(u.emp, co.inc, "employee", w.emp);

    // Grandfathering (0050) snapshots the contractors that exist now.
    const g50 = fs.readFileSync("migrations/0050_contractor_gate_legacy_exemptions.sql", "utf8").split("\n").filter((l) => !l.startsWith("\\")).join("\n")
      .replace("AND NOT EXISTS (SELECT 1 FROM paylink_migrations.applied WHERE version = '0050')", `AND w.company_id = ANY(ARRAY['${co.inc}','${co.props}','${co.outside}'])`)
      .replace(/INSERT INTO paylink_migrations\.applied[\s\S]*?DO NOTHING;/, "");
    await pool.query(g50);
    const exempted = (await pool.query(`SELECT worker_id FROM contractor_gate_legacy_exemptions WHERE company_id = ANY($1::varchar[])`, [[co.inc, co.props, co.outside]])).rows.map((r: any) => r.worker_id);
    ok("0050 grandfathers every existing active contractor and no employee", [w.kyle, w.inv, w.rival, w.outsider].every((x) => exempted.includes(x)) && !exempted.includes(w.emp));
    // A contractor added AFTER the snapshot must onboard.
    await worker(w.late, co.inc, "contractor", "invoiced_contractor");
    await user(u.late, co.inc, "contractor", w.late);

    // ── Postings ──────────────────────────────────────────────────────────────
    const deadline = new Date(Date.now() + 7 * 864e5).toISOString();
    let r: any = await svc.createPost(deps, ADMIN_P, co.props, {
      workerClassification: "contractor", scheduleType: "one_time", title: "Fill 1 & 2 oz Facial Tonic Bottles (synthetic)",
      summary: "Fill and cap bottles", scopeOfWork: "Fill 1 oz and 2 oz bottles", deliverables: "Filled, capped, labelled bottles",
      paymentTerms: "Net 15", compensationType: "fixed_bid", compensationMax: 900, applicationDeadline: deadline, numberOfOpenings: 2,
    });
    okR("Properties admin creates the posting", r, 201);
    const job = r.body;
    ok("new contractor postings default to the whole tenant (checkbox unchecked)", job.contractorAudience === "tenant");
    okR("publish", await svc.transitionPost(deps, ADMIN_P, job.id, "publish"), 200);
    r = await svc.createPost(deps, ADMIN_P, co.props, { workerClassification: "contractor", scheduleType: "one_time", title: "Storage Room Ventilation (synthetic, company-only)", summary: "x", applicationDeadline: deadline, contractorAudience: "company" });
    const restricted = r.body;
    await svc.transitionPost(deps, ADMIN_P, restricted.id, "publish");
    r = await svc.createPost(deps, ADMIN_P, co.props, { workerClassification: "contractor", scheduleType: "one_time", title: "Invite only (synthetic)", summary: "x", applicationDeadline: deadline, visibility: "invited_only" });
    const inviteOnly = r.body;
    await svc.transitionPost(deps, ADMIN_P, inviteOnly.id, "publish");
    const att = await svc.addPostAttachment(deps, ADMIN_P, job.id, { originalname: "spec.pdf", mimetype: "application/pdf", size: 9, buffer: Buffer.from("%PDF-1.4\n") });
    okR("posting attachment added", att, 201);

    // ── Discovery + direct links ─────────────────────────────────────────────
    console.log("discovery");
    const kyleList = (await svc.listAvailablePosts(deps, KYLE) as any).body;
    const kyleJob = kyleList.find((p: any) => p.id === job.id);
    ok("Inc contractor discovers the unrestricted Properties job and may submit", kyleJob?.acceptingSubmissions === true);
    ok("company-only Properties job is hidden from the Inc contractor", !kyleList.some((p: any) => p.id === restricted.id));
    ok("invite-only job stays hidden without an invitation", !kyleList.some((p: any) => p.id === inviteOnly.id));
    ok("Properties' own contractor still sees the company-only job", (await svc.listAvailablePosts(deps, RIVAL) as any).body.some((p: any) => p.id === restricted.id));
    ok("other-tenant contractor sees none of them", !(await svc.listAvailablePosts(deps, OUTSIDER) as any).body.some((p: any) => [job.id, restricted.id].includes(p.id)));
    ok("employee of Inc does not see contractor work of Properties", !(await svc.listAvailablePosts(deps, EMP) as any).body.some((p: any) => p.id === job.id));
    const detail = (await svc.getPost(deps, KYLE, job.id) as any).body;
    ok("direct link: detail open with attachments", detail?.acceptingSubmissions === true && detail.attachments.length === 1);
    okR("direct link to company-only job → 404", await svc.getPost(deps, KYLE, restricted.id), 404);
    okR("direct link from other tenant → 404", await svc.getPost(deps, OUTSIDER, job.id), 404);
    const attId = (att as any).body.id;
    okR("Inc contractor downloads the posting attachment", await svc.authorizeAttachmentDownload(deps, KYLE, attId), 200);
    okR("other-tenant contractor cannot download it", await svc.authorizeAttachmentDownload(deps, OUTSIDER, attId), 404);
    okR("Inc contractor asks a question", await svc.askQuestion(deps, KYLE, job.id, "Are labels provided?"), 201);
    okR("other-tenant contractor cannot ask", await svc.askQuestion(deps, OUTSIDER, job.id, "?"), 404);
    okR("company-only job refuses a sibling question", await svc.askQuestion(deps, KYLE, restricted.id, "?"), 404);

    // ── Bids ─────────────────────────────────────────────────────────────────
    console.log("bids");
    const kyleBid = (await svc.createBid(deps, KYLE, job.id, { scopeAndDeliverables: "Fill 500 bottles", rateType: "hourly", hourlyRate: 25, estimatedHours: 20 })) as any;
    okR("hourly contractor drafts a bid", kyleBid, 201);
    ok("bid is owned by the POSTING company, same contractor profile", kyleBid.body && (await pool.query(`SELECT company_id, contractor_id, tenant_id FROM contractor_job_bids WHERE id = $1`, [kyleBid.body.id])).rows[0]?.company_id === co.props);
    okR("hourly bid submitted", await svc.submitBid(deps, KYLE, kyleBid.body.id), 200);
    const invBid = (await svc.createBid(deps, INV, job.id, { scopeAndDeliverables: "Fill all bottles", rateType: "fixed", proposedAmount: 850, estimatedHours: 12 })) as any;
    okR("invoice contractor drafts a fixed bid", invBid, 201);
    okR("fixed bid submitted", await svc.submitBid(deps, INV, invBid.body.id), 200);
    okR("Inc contractor cannot bid on the company-only job", await svc.createBid(deps, KYLE, restricted.id, { scopeAndDeliverables: "x", estimatedHours: 1, proposedAmount: 1 }), 404);
    okR("other-tenant contractor cannot bid", await svc.createBid(deps, OUTSIDER, job.id, { scopeAndDeliverables: "x", estimatedHours: 1, proposedAmount: 1 }), 404);
    okR("employee cannot bid", await svc.createBid(deps, EMP, job.id, { scopeAndDeliverables: "x", estimatedHours: 1, proposedAmount: 1 }), 403);
    okR("inactive contractor cannot bid", await svc.createBid(deps, ctr(u.kyle, w.kyle, co.inc, "hourly_contractor", "contractor", "terminated"), job.id, { scopeAndDeliverables: "x", estimatedHours: 1, proposedAmount: 1 }), 404);
    okR("duplicate bid refused", await svc.createBid(deps, KYLE, job.id, { scopeAndDeliverables: "x", estimatedHours: 1, proposedAmount: 1 }), 409);
    // Competing bid privacy
    okR("a contractor cannot read a competitor's bid versions", await svc.listBidVersions(deps, INV, kyleBid.body.id), 404);
    okR("a contractor cannot list a competitor's attachments", await svc.listBidAttachments(deps, INV, kyleBid.body.id), 404);
    okR("a contractor cannot edit a competitor's bid", await svc.updateBid(deps, INV, kyleBid.body.id, { coverMessage: "x" }), 404);
    okR("a contractor cannot list the posting's bids", await svc.listBidsForPost(deps, KYLE, job.id), 404);
    const myBids = (await svc.listMyBids(deps, KYLE) as any).body;
    ok("My Proposals lists only my bid, labelled with the paying company", myBids.length === 1 && myBids[0].id === kyleBid.body.id && myBids[0].companyId === co.props);
    okR("bid attachment by its owner (cross-company)", await svc.addBidAttachment(deps, KYLE, kyleBid.body.id, { originalname: "rate.pdf", mimetype: "application/pdf", size: 9, buffer: Buffer.from("%PDF-1.4\n") }), 201);
    ok("cross-company submitted bid appears in worker summary", (await svc.workerSummary(deps, KYLE) as any).body.activeProposals === 1);
    ok("another tenant has no active bid", (await svc.workerSummary(deps, OUTSIDER) as any).body.activeProposals === 0);
    // Admin review + negotiation
    okR("Inc admin cannot see Properties' bids", await svc.listBidsForPost(deps, ADMIN_I, job.id), 404);
    okR("Properties admin lists both bids", await svc.listBidsForPost(deps, ADMIN_P, job.id), 200);
    okR("Properties admin requests a revision", await svc.reviewBid(deps, ADMIN_P, kyleBid.body.id, "request_revision", { note: "Lower the rate to 24" }), 200);
    ok("revision requested appears in worker summary", (await svc.workerSummary(deps, KYLE) as any).body.revisionRequested === 1);
    okR("Inc admin cannot review it", await svc.reviewBid(deps, ADMIN_I, kyleBid.body.id, "shortlist"), 404);
    okR("contractor revises the rate", await svc.updateBid(deps, KYLE, kyleBid.body.id, { hourlyRate: 24 }), 200);
    okR("contractor resubmits", await svc.submitBid(deps, KYLE, kyleBid.body.id), 200);
    ok("resubmission clears revision count", (await svc.workerSummary(deps, KYLE) as any).body.revisionRequested === 0);
    okR("Properties admin shortlists", await svc.reviewBid(deps, ADMIN_P, kyleBid.body.id, "shortlist"), 200);

    // ── Gate (same-tenant payer + grandfathering) ────────────────────────────
    console.log("gate");
    const g = (workerId: string, companyId: string, sessionCompanyId: string | null = null) => gate.evaluateContractorGate(db as any, { workerId, companyId, sessionCompanyId });
    let gr = await g(w.kyle, co.props);
    ok(`grandfathered Inc contractor passes the gate on a Properties record (${gr.missing.join(",")})`, gr.allowed);
    gr = await g(w.kyle, co.inc, co.inc);
    ok("…and acting for themself from their own session company", gr.allowed);
    gr = await g(w.kyle, co.props, co.props);
    ok("a session in another company is refused (company_access)", !gr.allowed && gr.missing.includes("company_access"));
    gr = await g(w.kyle, co.outside);
    ok("a record of another tenant is refused (company_access + tenant_access)", !gr.allowed && gr.missing.includes("company_access"));
    gr = await g(w.late, co.props);
    ok("a contractor added after the snapshot must onboard", !gr.allowed && gr.missing.includes("onboarding_not_started"));
    await pool.query(`UPDATE contractor_gate_legacy_exemptions SET revoked_at = now() WHERE worker_id = $1`, [w.inv]);
    ok("a revoked exemption no longer passes", !(await g(w.inv, co.props)).allowed);
    await pool.query(`UPDATE contractor_gate_legacy_exemptions SET revoked_at = NULL WHERE worker_id = $1`, [w.inv]);

    // ── Award (concurrency, idempotency, tampering) ──────────────────────────
    console.log("award");
    okR("Inc admin cannot award Properties' bid", await svc.awardBid(deps, ADMIN_I, kyleBid.body.id, `k-${sfx}-x`), 404);
    okR("other-tenant admin cannot award", await svc.awardBid(deps, ADMIN_O, kyleBid.body.id, `k-${sfx}-y`), 404);
    const [a1, a2] = await Promise.all([
      svc.awardBid(deps, ADMIN_P, kyleBid.body.id, `k-${sfx}-1`),
      svc.awardBid(deps, ADMIN_P, kyleBid.body.id, `k-${sfx}-2`),
    ]) as any[];
    ok(`concurrent awards of one bid: exactly one wins (${a1.status}/${a2.status})`, [a1.status, a2.status].sort().join() === "201,409");
    const win = a1.status === 201 ? a1 : a2;
    const winKey = a1.status === 201 ? `k-${sfx}-1` : `k-${sfx}-2`;
    const replay: any = await svc.awardBid(deps, ADMIN_P, kyleBid.body.id, winKey);
    ok("retrying the award returns the same proposal", replay.status === 200 && replay.body.replayed && replay.body.proposalId === win.body.proposalId);
    const kyleProp = (await pool.query(`SELECT * FROM contractor_proposals WHERE id = $1`, [win.body.proposalId])).rows[0];
    ok("proposal: posting company + original worker + job reference", kyleProp.company_id === co.props && kyleProp.contractor_id === w.kyle && kyleProp.job_post_id === job.id && kyleProp.job_bid_id === kyleBid.body.id);
    ok("proposal carries the agreed hourly pricing", kyleProp.pricing_type === "hourly" && Number(kyleProp.hourly_rate) === 24);
    const invAward: any = await svc.awardBid(deps, ADMIN_P, invBid.body.id, `k-${sfx}-3`);
    okR("fixed bid awarded (second opening)", invAward, 201);
    const invProp = (await pool.query(`SELECT * FROM contractor_proposals WHERE id = $1`, [invAward.body.proposalId])).rows[0];
    ok("fixed proposal amount = agreed amount", invProp.pricing_type === "fixed" && Number(invProp.amount) === 850);

    // ── Restriction change after award ───────────────────────────────────────
    console.log("restriction change");
    await pool.query(`UPDATE job_posts SET status = 'published', closed_at = NULL, close_reason = NULL, number_of_openings = 5 WHERE id = $1`, [job.id]);
    okR("Properties checks 'Only contractors onboarded with this company'", await svc.updatePost(deps, ADMIN_P, job.id, { contractorAudience: "company" }), 200);
    ok("the job disappears from sibling discovery", !(await svc.listAvailablePosts(deps, LATE) as any).body.some((p: any) => p.id === job.id));
    okR("a new sibling bid is refused", await svc.createBid(deps, LATE, job.id, { scopeAndDeliverables: "x", estimatedHours: 1, proposedAmount: 1 }), 404);
    const kept = (await svc.getPost(deps, KYLE, job.id) as any);
    ok("the awarded contractor keeps read access to the posting and their bid", kept.status === 200 && kept.body.acceptingSubmissions === false && kept.body.myBid?.id === kyleBid.body.id);
    ok("existing proposals are untouched", (await pool.query(`SELECT count(*)::int n FROM contractor_proposals WHERE id = ANY($1::varchar[])`, [[kyleProp.id, invProp.id]])).rows[0].n === 2);

    // ── Agreement → invoice ──────────────────────────────────────────────────
    console.log("agreement invoices");
    const contract = async (prop: any, total: unknown) => (await pool.query(
      `INSERT INTO contractor_contracts (company_id, contractor_id, proposal_id, contract_number, title, total_value, status)
       VALUES ($1,$2,$3,$4,$5,$6,'sent') RETURNING *`, [prop.company_id, prop.contractor_id, prop.id, `CON-${sfx}-${prop.id.slice(0, 4)}`, prop.title, total])).rows[0];
    const kyleCon = await contract(kyleProp, null);
    const invCon = await contract(invProp, 850);
    const actorP = { userId: u.adminProps, canManageCompany: async (cid: string) => cid === co.props };
    const actorI = { userId: u.adminInc, canManageCompany: async (cid: string) => cid === co.inc };
    okR("unsigned agreement cannot be invoiced", await ai.createAgreementInvoice(pool, actorP, invCon.id, {}), 409);
    // Simulated verified signing (the state the Documenso/internal flow writes).
    await pool.query(`UPDATE contractor_contracts SET status = 'fully_signed', fully_signed_at = now() WHERE id = ANY($1::varchar[])`, [[kyleCon.id, invCon.id]]);
    okR("Inc admin cannot invoice Properties' agreement", await ai.createAgreementInvoice(pool, actorI, invCon.id, {}), 404);
    const [f1, f2] = await Promise.all([ai.createAgreementInvoice(pool, actorP, invCon.id, {}), ai.createAgreementInvoice(pool, actorP, invCon.id, {})]) as any[];
    ok(`fixed agreement: concurrent requests make one invoice (${f1.status}/${f2.status})`, [f1.status, f2.status].sort().join() === "200,201" && f1.body.invoice.id === f2.body.invoice.id);
    const invInvoice = f1.body.invoice;
    ok("fixed invoice: agreed amount, Properties, same contractor", Number(invInvoice.amount) === 850 && invInvoice.company_id === co.props && invInvoice.contractor_id === w.inv);
    okR("hourly agreement needs a period + approved hours", await ai.createAgreementInvoice(pool, actorP, kyleCon.id, {}), 400);
    okR("approved hours above the period's hours are refused", await ai.createAgreementInvoice(pool, actorP, kyleCon.id, { periodStart: `${year}-01-05`, periodEnd: `${year}-01-05`, approvedHours: 25 }), 400);
    const h1: any = await ai.createAgreementInvoice(pool, actorP, kyleCon.id, { periodStart: `${year}-01-05`, periodEnd: `${year}-01-11`, approvedHours: "18.5" });
    okR("hourly invoice: approved hours × agreed rate", h1, 201);
    ok("18.5 h × $24 = $444.00", Number(h1.body.invoice.amount) === 444 && Number(h1.body.invoice.approved_hours) === 18.5);
    const h1b: any = await ai.createAgreementInvoice(pool, actorP, kyleCon.id, { periodStart: `${year}-01-05`, periodEnd: `${year}-01-11`, approvedHours: "18.5" });
    ok("retry of the same period returns the same invoice", h1b.status === 200 && h1b.body.replayed && h1b.body.invoice.id === h1.body.invoice.id);
    okR("an overlapping period is refused", await ai.createAgreementInvoice(pool, actorP, kyleCon.id, { periodStart: `${year}-01-10`, periodEnd: `${year}-01-16`, approvedHours: 5 }), 409);
    okR("tampered hours string is refused", await ai.createAgreementInvoice(pool, actorP, kyleCon.id, { periodStart: `${year}-01-12`, periodEnd: `${year}-01-18`, approvedHours: "5e1" }), 400);
    ok("plan: recurring uses the agreed per-period amount", (() => { const p = ai.planAgreementInvoice({ id: "c" }, { pricing_type: "recurring", amount: "300" }, { periodStart: "2026-02-01", periodEnd: "2026-02-28" }); return p.ok && p.amount === "300.00" && p.key === "c:2026-02-01:2026-02-28"; })());
    ok("plan: a pricing type in the request cannot change the stored terms", (() => { const p = ai.planAgreementInvoice({ id: "c", total_value: "850" }, { pricing_type: "fixed", amount: "850" }, { approvedHours: 999 } as any); return p.ok && p.amount === "850.00"; })());

    // ── Simulated check settlement under Properties ──────────────────────────
    console.log("settlement + reporting");
    await pool.query(`UPDATE contractor_invoices SET status = 'approved' WHERE id = ANY($1::varchar[])`, [[invInvoice.id, h1.body.invoice.id]]);
    const pay = async (inv: any, amount: number, method: string, extra: Record<string, unknown> = {}) => (await pool.query(
      `INSERT INTO contractor_payments (invoice_id, company_id, contractor_id, amount, payment_method, payment_provider, status, paid_at, reference_number, idempotency_key)
       VALUES ($1,$2,$3,$4,$5,$6,'completed',$7,$8,$9) RETURNING *`,
      [inv.id, inv.company_id, inv.contractor_id, amount, method, extra.provider ?? null, extra.paidAt ?? new Date(), extra.ref ?? `CHK-${sfx}`, `idem-${crypto.randomUUID()}`])).rows[0];
    const chk = await pay(h1.body.invoice, 444, "check", { ref: `CHK-1001-${sfx}` });
    ok("simulated check: Properties, same contractor, check reference kept", chk.company_id === co.props && chk.contractor_id === w.kyle && chk.reference_number === `CHK-1001-${sfx}`);
    await pay(invInvoice, 500, "check");
    const voided = await pay(invInvoice, 350, "check");
    await pool.query(`UPDATE contractor_payments SET status = 'void', voided_at = now(), void_reason = 'synthetic void' WHERE id = $1`, [voided.id]);
    await pay(invInvoice, 100, "other", { provider: "stripe" });
    await pay(invInvoice, 50, "check", { paidAt: new Date(Date.UTC(year - 1, 11, 31, 12)) });

    const kyleTotals = await totals.contractorTotalsByPayer(pool, w.kyle, year, null);
    ok("Kyle-equivalent YTD: one payer, Properties, $444 reportable", kyleTotals.length === 1 && kyleTotals[0].companyId === co.props && kyleTotals[0].reportable === "444.00");
    const invTotals = await totals.contractorTotalsByPayer(pool, w.inv, year, null);
    const ip = invTotals.find((x) => x.companyId === co.props)!;
    ok(`invoice contractor YTD: void, card-network and prior-year payments excluded (${ip?.reportable})`, ip?.reportable === "500.00" && ip.cardNetwork === "100.00");
    ok(`approved-but-unpaid balance kept separately (${ip?.approvedUnpaid})`, ip?.approvedUnpaid === "200.00");
    ok(`threshold is $${totals.necThreshold(year)} for ${year}`, ip?.threshold === (year >= 2026 ? 2000 : 600) && ip.meetsThreshold === false);
    ok("an admin scoped to Inc sees no Properties payments", (await totals.contractorTotalsByPayer(pool, w.kyle, year, [co.inc])).length === 0);
    ok("prior year lands in the prior year", (await totals.contractorTotalsByPayer(pool, w.inv, year - 1, null)).find((x) => x.companyId === co.props)?.reportable === "50.00");

    const sums = await storage.generateAll1099Summaries(co.props, year);
    const s1 = sums.find((s) => s.workerId === w.kyle), s2 = sums.find((s) => s.workerId === w.inv);
    ok("Properties' 1099 summaries include the Inc contractors it paid", !!s1 && !!s2 && s1.totalCompensation === "444.00" && s2.totalCompensation === "500.00");
    ok("…with the year's threshold", Number(s1?.threshold) === totals.necThreshold(year));
    const incSums = await storage.generateAll1099Summaries(co.inc, year);
    ok("Inc reports $0 for payments it did not make (no double counting)", incSums.filter((s) => [w.kyle, w.inv].includes(s.workerId)).every((s) => Number(s.totalCompensation) === 0));
  } finally {
    const cos = [co.inc, co.props, co.outside];
    const q = (s: string, p: unknown[] = [cos]) => pool.query(s, p).catch((e) => console.error("cleanup:", e.message));
    await q(`DELETE FROM contractor_1099_summaries WHERE company_id = ANY($1::varchar[])`);
    await q(`DELETE FROM contractor_payments WHERE company_id = ANY($1::varchar[])`);
    await q(`DELETE FROM contractor_invoices WHERE company_id = ANY($1::varchar[])`);
    await q(`DELETE FROM contractor_contracts WHERE company_id = ANY($1::varchar[])`);
    await q(`DELETE FROM proposal_approval_events WHERE proposal_id IN (SELECT id FROM contractor_proposals WHERE company_id = ANY($1::varchar[]))`);
    await q(`DELETE FROM contractor_notifications WHERE company_id = ANY($1::varchar[])`);
    for (const t of ["job_post_events", "job_post_attachments", "contractor_job_questions", "contractor_job_invitations", "contractor_job_bid_events", "contractor_job_bid_versions"]) await q(`DELETE FROM ${t} WHERE company_id = ANY($1::varchar[])`);
    await q(`DELETE FROM contractor_proposals WHERE company_id = ANY($1::varchar[])`);
    await q(`DELETE FROM contractor_job_bids WHERE company_id = ANY($1::varchar[])`);
    await q(`DELETE FROM job_posts WHERE company_id = ANY($1::varchar[])`);
    await q(`DELETE FROM authorization_audit_log WHERE company_id = ANY($1::varchar[])`);
    await q(`DELETE FROM contractor_gate_legacy_exemptions WHERE company_id = ANY($1::varchar[])`);
    await q(`DELETE FROM users WHERE company_id = ANY($1::varchar[])`);
    await q(`DELETE FROM workers WHERE company_id = ANY($1::varchar[])`);
    await q(`DELETE FROM tenant_companies WHERE company_id = ANY($1::varchar[])`);
    await q(`DELETE FROM tenants WHERE id = ANY($1::varchar[])`, [[t1, t2].filter(Boolean)]);
    await q(`DELETE FROM companies WHERE id = ANY($1::varchar[])`);
    const left = await pool.query(`SELECT (SELECT count(*) FROM companies WHERE id = ANY($1::varchar[])) + (SELECT count(*) FROM contractor_invoices WHERE company_id = ANY($1::varchar[])) AS n`, [cos]);
    console.log(`cleanup: ${Number(left.rows[0].n) === 0 ? "zero residue" : "RESIDUE " + left.rows[0].n}`);
    await pool.end();
    fs.rmSync(storeDir, { recursive: true, force: true });
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
