/**
 * Job board — postings + the CONTRACTOR proposal path (migration 0029).
 * The EMPLOYEE application path lives in ./employment.ts and shares only the
 * posting primitives exported from here.
 *
 * Every operation re-derives authorization from STORED data:
 *   posting/bid id → load row → stored company_id (+ tenant consistency) →
 *   actor.canManageCompany(company)  (administrators/managers), or
 *   actor.worker (worker id + worker company + worker type) for worker operations.
 * Request-supplied company ids are only ever used for list scoping after the
 * route has authorized them. Cross-company / cross-tenant / other-contractor
 * rows answer 404 so existence never leaks.
 *
 * State changes validate through ./rules, run inside one transaction with row
 * locks taken in a fixed order (posting → bid) and write an immutable event to
 * job_post_events / contractor_job_bid_events in the same transaction. Notifications are in-app
 * only (contractor_notifications), written after commit, best-effort, and never
 * carry bid amounts or documents.
 *
 * Dependencies are injected (pool, tenant gate, tenant lookup) so the DB test
 * suite drives the real SQL against a disposable database.
 */
import { ensureContractForProposal } from "../contractor-marketplace/contract-phase";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Pool, PoolClient } from "pg";
import {
  awardProposalAmount, bidIsContractorEditable, bidVisibleToAdmin, dateOnlyString, decideBidTransition,
  decideClassificationChange, decideFill, decidePostEdit, decidePostTransition, derivePostDefaults,
  effectiveOpenings, employmentIndicators, hasUnacknowledgedIndicators, isoDate, JSON_POST_COLUMNS,
  MATERIAL_POST_FIELDS, normalizeBidInput, normalizePostInput, POST_FIELD_COLUMNS, projectApplicationForApplicant, projectBidForAdmin,
  projectBidForContractor, projectPostForAdmin, projectPostForWorker, reconcileClassificationColumns,
  submissionCta, submissionsOpen, validateBidForSubmit, validatePostShape, workerEligibleForPost,
  type BidAction, type PostAction, type PostField, type WorkerIdentity,
} from "./rules";
import { APPLICANT_VISIBLE_SQL, applicantCanSeePost, type ApplicantIdentity } from "./applicant-visibility";

// ── Types ───────────────────────────────────────────────────────────────────
type Q = Pool | PoolClient;

export interface JobBoardActor {
  userId: string;
  /** true only for an administrator/manager role WITH access to that company (fail closed). */
  canManageCompany(companyId: string): Promise<boolean>;
  /** The caller's worker identity (users.worker_id → workers), any worker type, or null. */
  worker: WorkerIdentity | null;
  /**
   * Limited applicant identity (users.role = 'applicant', migration 0030), or
   * null. An applicant is never a worker: it can browse employee postings made
   * available to it and manage only its own applications.
   */
  applicant?: ApplicantIdentity | null;
}

export interface JobBoardDeps {
  pool: Pool;
  tenantGate(companyId: string): Promise<{ allowed: boolean; reason?: string }>;
  tenantIdForCompany(companyId: string): Promise<string | null>;
  now?: () => Date;
}

export type Result<T = unknown> = { ok: true; status: number; body: T } | { ok: false; status: number; message: string };

export type { WorkerIdentity };

export class JobBoardError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function fail(status: number, message: string): never {
  throw new JobBoardError(status, message);
}
const NOT_FOUND_POST = "Job posting not found";
const NOT_FOUND_BID = "Bid not found";
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function run(fn: () => Promise<{ status?: number; body: unknown }>): Promise<Result> {
  try {
    const r = await fn();
    return { ok: true, status: r.status ?? 200, body: r.body };
  } catch (e: any) {
    if (e instanceof JobBoardError) return { ok: false, status: e.status, message: e.message };
    if (e?.code === "23505") return { ok: false, status: 409, message: "This action conflicts with an existing record" };
    if (e?.code === "23514") return { ok: false, status: 400, message: "The values supplied are not allowed" };
    throw e;
  }
}

export async function tx<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** True once migration 0029 has been applied. Routes answer 503 until then. */
export async function jobBoardSchemaReady(pool: Pool): Promise<boolean> {
  const r = await pool.query(
    `SELECT to_regclass('public.job_posts') AS a, to_regclass('public.contractor_job_bid_events') AS b,
            to_regclass('public.employment_applications') AS c, to_regclass('public.employment_application_documents') AS d`);
  const x = r.rows[0] ?? {};
  return !!(x.a && x.b && x.c && x.d);
}

// ── Loading + authorization primitives ──────────────────────────────────────
export async function loadPost(deps: JobBoardDeps, q: Q, id: string, lock: "" | "FOR UPDATE" | "FOR SHARE" = ""): Promise<any> {
  if (!UUID_RE.test(String(id))) fail(404, NOT_FOUND_POST);
  const r = await q.query(`SELECT * FROM job_posts WHERE id = $1 ${lock}`, [id]);
  const post = r.rows[0];
  if (!post) fail(404, NOT_FOUND_POST);
  await assertTenantConsistent(deps, post);
  return post;
}

async function loadBid(deps: JobBoardDeps, q: Q, id: string, lock: "" | "FOR UPDATE" = ""): Promise<any> {
  if (!UUID_RE.test(String(id))) fail(404, NOT_FOUND_BID);
  const r = await q.query(`SELECT * FROM contractor_job_bids WHERE id = $1 ${lock}`, [id]);
  const bid = r.rows[0];
  if (!bid) fail(404, NOT_FOUND_BID);
  await assertTenantConsistent(deps, bid);
  return bid;
}

/** A row stamped with a tenant must still belong to that tenant (company moved → unreachable, fail closed). */
export async function assertTenantConsistent(deps: JobBoardDeps, row: { tenant_id: string | null; company_id: string }) {
  if (!row.tenant_id) return;
  const current = await deps.tenantIdForCompany(row.company_id);
  if (current !== row.tenant_id) fail(404, "Not found");
}

export async function canManage(actor: JobBoardActor, companyId: string): Promise<boolean> {
  try { return await actor.canManageCompany(companyId); } catch { return false; }
}

export async function requireManage(actor: JobBoardActor, companyId: string, notFound: string) {
  if (!(await canManage(actor, companyId))) fail(404, notFound);
}

export async function requireGate(deps: JobBoardDeps, companyId: string) {
  let g: { allowed: boolean; reason?: string };
  try { g = await deps.tenantGate(companyId); } catch { g = { allowed: false, reason: "Account status could not be verified" }; }
  if (!g.allowed) fail(403, g.reason || "This company's account is not active");
}

function requireContractor(actor: JobBoardActor): WorkerIdentity {
  const c = actor.worker;
  if (!c || c.workerType !== "contractor" || !c.companyId) fail(403, "Only contractors can do this");
  return c!;
}

/** Any active worker identity (contractor or employee) — browsing + employee applications. */
export function requireWorker(actor: JobBoardActor): WorkerIdentity {
  const w = actor.worker;
  if (!w || !w.companyId || (w.workerType !== "contractor" && w.workerType !== "employee")) fail(403, "Only workers can do this");
  return w!;
}

/** Contractor-only operations on a posting: an employee position never takes bids, invitations or bid questions. */
function requireContractorPost(post: any) {
  if (post.worker_classification !== "contractor") fail(409, "This is an employee position — use Apply instead of a proposal");
}

async function isInvited(q: Q, postId: string, workerId: string): Promise<boolean> {
  const r = await q.query(`SELECT 1 FROM contractor_job_invitations WHERE job_post_id = $1 AND contractor_id = $2 AND status = 'invited'`, [postId, workerId]);
  return r.rows.length > 0;
}

/**
 * Can this worker see the posting? `hasBid` = they already have a submission
 * of the posting's own kind (bid for contractor work, application for an
 * employee position) — which keeps it visible after the posting closes.
 */
/**
 * Both companies resolve to exactly one tenant, and it is `tenantId`. A company
 * with no mapping, or mapped to more than one tenant, never matches (fail closed).
 */
export async function companiesShareTenant(q: Q, companyA: string | null | undefined, companyB: string | null | undefined, tenantId: string | null | undefined): Promise<boolean> {
  if (!companyA || !companyB || !tenantId) return false;
  const r = await q.query(
    `SELECT company_id FROM tenant_companies WHERE company_id IN ($1, $2)
     GROUP BY company_id HAVING count(DISTINCT tenant_id) = 1 AND bool_and(tenant_id = $3)`,
    [companyA, companyB, tenantId],
  );
  return r.rows.length === (companyA === companyB ? 1 : 2);
}

/**
 * May this worker take part in a posting of ANOTHER company? Only contractor
 * work whose audience is the whole tenant ("Only contractors onboarded with
 * this company" unchecked), for a contractor of a company in the posting's
 * verified tenant. Same-company postings answer true.
 */
export async function crossCompanyContractorAllowed(q: Q, post: any, who: WorkerIdentity): Promise<boolean> {
  if (!who.companyId) return false;
  if (who.companyId === post.company_id) return true;
  if (who.workerType !== "contractor" || post.worker_classification !== "contractor") return false;
  if ((post.contractor_audience ?? "tenant") !== "tenant" || !post.tenant_id) return false;
  return companiesShareTenant(q, who.companyId, post.company_id, post.tenant_id);
}

export async function workerCanSeePost(q: Q, post: any, who: WorkerIdentity, userId: string): Promise<{ eligible: boolean; hasBid: boolean }> {
  if (!who.companyId) return { eligible: false, hasBid: false };
  // Visibility can widen only through an unchecked company restriction AND a
  // verified shared tenant. A contractor who already bid keeps read access to
  // the posting and their own bid even after the restriction is checked.
  const crossOk = await crossCompanyContractorAllowed(q, post, who);
  const mine = post.worker_classification === "employee"
    ? await q.query(`SELECT 1 FROM employment_applications WHERE job_post_id = $1 AND applicant_user_id = $2 LIMIT 1`, [post.id, userId])
    : await q.query(`SELECT 1 FROM contractor_job_bids WHERE job_post_id = $1 AND contractor_id = $2 LIMIT 1`, [post.id, who.workerId]);
  const hasBid = mine.rows.length > 0;
  const invited = post.worker_classification === "contractor" ? await isInvited(q, post.id, who.workerId) : false;
  if (!crossOk) {
    // Restriction checked after the bid: keep read access to the posting and the
    // contractor's own bid, but only while both companies share the tenant.
    const keep = hasBid && post.worker_classification === "contractor" && await companiesShareTenant(q, who.companyId, post.company_id, post.tenant_id);
    return { eligible: false, hasBid: keep };
  }
  const eligible = post.status === "published" &&
    workerEligibleForPost(post, { ...who, companyId: post.company_id }, invited);
  return { eligible, hasBid };
}

/**
 * The contractor must own the bid. A bid belongs to the POSTING company, so a
 * contractor of a sibling company owns it only while both companies still
 * resolve to the bid's tenant (company moved tenants → unreachable, fail closed).
 */
async function requireOwnBid(q: Q, bid: any, who: WorkerIdentity) {
  if (!who.workerId || bid.contractor_id !== who.workerId || !who.companyId) fail(404, NOT_FOUND_BID);
  if (bid.company_id === who.companyId) return;
  if (!(await companiesShareTenant(q, who.companyId, bid.company_id, bid.tenant_id))) fail(404, NOT_FOUND_BID);
}

/** Immutable audit row: bid-level events → contractor_job_bid_events, everything else → job_post_events. */
export async function event(q: Q, e: {
  post: { id: string; company_id: string; tenant_id: string | null };
  bidId?: string | null; type: string; oldStatus?: string | null; newStatus?: string | null;
  actorUserId?: string | null; actorWorkerId?: string | null; details?: Record<string, unknown> | null;
}) {
  const params = [e.post.tenant_id, e.post.company_id, e.post.id, e.type, e.oldStatus ?? null, e.newStatus ?? null,
    e.actorUserId ?? null, e.actorWorkerId ?? null, e.details ? JSON.stringify(e.details) : null];
  if (e.bidId) {
    await q.query(
      `INSERT INTO contractor_job_bid_events (tenant_id, company_id, job_post_id, event_type, old_status, new_status, actor_user_id, actor_worker_id, details, bid_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [...params, e.bidId]);
  } else {
    await q.query(
      `INSERT INTO job_post_events (tenant_id, company_id, job_post_id, event_type, old_status, new_status, actor_user_id, actor_worker_id, details)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, params);
  }
}

async function snapshotBid(q: Q, bid: any, userId: string) {
  const snap: Record<string, unknown> = {};
  for (const k of ["status", "cover_message", "scope_and_deliverables", "proposed_amount", "rate_type", "hourly_rate", "estimated_hours",
    "proposed_schedule", "availability", "estimated_start_date", "estimated_completion_date", "recurrence_terms", "assumptions", "exclusions"]) snap[k] = bid[k];
  await q.query(
    `INSERT INTO contractor_job_bid_versions (tenant_id, company_id, job_post_id, bid_id, revision_number, snapshot, created_by_user_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [bid.tenant_id, bid.company_id, bid.job_post_id, bid.id, bid.revision_number, JSON.stringify(snap), userId],
  );
}

// ── Notifications (in-app only; after commit; best-effort) ──────────────────
export interface Note { companyId: string; type: string; title: string; body?: string; entityType: string; entityId: string; actionUrl?: string }

export async function notifyWorkers(pool: Pool, workerIds: string[], n: Note) {
  if (!workerIds.length) return;
  try {
    await pool.query(
      `INSERT INTO contractor_notifications (worker_id, user_id, company_id, notification_type, title, body, entity_type, entity_id, action_url)
       SELECT w.id, (SELECT u.id FROM users u WHERE u.worker_id = w.id LIMIT 1), $2::varchar, $3::text, $4::text, $5::text, $6::text, $7::varchar, $8::text
         FROM workers w WHERE w.id = ANY($1::varchar[])
          AND (w.company_id = $2::varchar OR EXISTS (
            SELECT 1 FROM tenant_companies a JOIN tenant_companies b ON b.tenant_id = a.tenant_id
             WHERE a.company_id = w.company_id AND b.company_id = $2::varchar))`,
      [workerIds, n.companyId, n.type, n.title, n.body ?? null, n.entityType, n.entityId, n.actionUrl ?? "/app/contractor-hub?section=jobs"],
    );
  } catch (e) {
    console.error("[job-board] contractor notification failed:", (e as Error)?.message);
  }
}

/** Where an administrator reviews submitted proposals. */
const PROPOSAL_QUEUE_URL = "/app/contractor-hub?section=proposals";

/** Home roles and company grants whose holders review a company's submissions. */
const REVIEWER_HOME_ROLES = ["admin", "manager", "owner", "tenant_owner", "tenant_admin", "tenant_manager"];
const REVIEWER_GRANT_ROLES = REVIEWER_HOME_ROLES;
const REVIEWER_PLATFORM_ROLES = ["platform_super_admin", "platform_admin", "platform_owner"];

/**
 * Everyone who reviews this company's submissions: its own administrators and
 * the people granted an administrator role in it. A company with neither is run
 * by platform administrators, so they are told instead — otherwise a submission
 * would reach nobody.
 */
export async function notifyCompanyAdmins(pool: Pool, n: Note) {
  try {
    await pool.query(
      `WITH own AS (
         SELECT u.id FROM users u
          WHERE u.is_active IS NOT FALSE
            AND ((u.company_id = $1::varchar AND u.role = ANY($8::text[]))
              OR (u.role NOT LIKE 'platform\\_%' AND u.role <> 'applicant' AND EXISTS (
                    SELECT 1 FROM company_user_access a WHERE a.user_id = u.id AND a.company_id = $1::varchar
                       AND a.is_active AND a.role = ANY($9::text[]))))
       ), recipients AS (
         SELECT id FROM own
         UNION
         SELECT u.id FROM users u WHERE u.is_active IS NOT FALSE AND u.role = ANY($10::text[]) AND NOT EXISTS (SELECT 1 FROM own)
       )
       INSERT INTO contractor_notifications (worker_id, user_id, company_id, notification_type, title, body, entity_type, entity_id, action_url)
       SELECT NULL, r.id, $1::varchar, $2::text, $3::text, $4::text, $5::text, $6::varchar, $7::text FROM recipients r LIMIT 25`,
      [n.companyId, n.type, n.title, n.body ?? null, n.entityType, n.entityId, n.actionUrl ?? "/app/contractor-hub?section=jobs",
        REVIEWER_HOME_ROLES, REVIEWER_GRANT_ROLES, REVIEWER_PLATFORM_ROLES],
    );
  } catch (e) {
    console.error("[job-board] admin notification failed:", (e as Error)?.message);
  }
}

async function activeBidderIds(pool: Pool, postId: string): Promise<string[]> {
  const r = await pool.query(
    `SELECT contractor_id FROM contractor_job_bids WHERE job_post_id = $1 AND status IN ('submitted','under_review','shortlisted','revision_requested','draft')`,
    [postId],
  );
  return r.rows.map((x: any) => x.contractor_id);
}

/** Workers who can see a freshly published posting (company-bound; capped). */
async function eligibleWorkerIds(pool: Pool, post: any): Promise<string[]> {
  const r = await pool.query(
    `SELECT w.id, w.company_id, w.worker_type, w.worker_group, w.status,
            EXISTS (SELECT 1 FROM contractor_job_invitations i WHERE i.job_post_id = $2 AND i.contractor_id = w.id AND i.status = 'invited') AS invited
       FROM workers w WHERE w.company_id = $1 AND w.worker_type IN ('contractor','employee') LIMIT 2000`,
    [post.company_id, post.id],
  );
  return r.rows
    .filter((w: any) => workerEligibleForPost(post, { workerId: w.id, companyId: w.company_id, workerType: w.worker_type, workerGroup: w.worker_group, status: w.status }, w.invited))
    .map((w: any) => w.id);
}

/** Workers with a live submission on the posting, whichever path it uses. */
export async function activeCandidateWorkerIds(pool: Pool, post: any): Promise<string[]> {
  if (post.worker_classification === "employee") {
    const r = await pool.query(
      `SELECT DISTINCT applicant_worker_id FROM employment_applications
        WHERE job_post_id = $1 AND applicant_worker_id IS NOT NULL AND status IN ('draft','submitted','under_review','interviewing','offer_extended')`,
      [post.id]);
    return r.rows.map((x: any) => x.applicant_worker_id);
  }
  return activeBidderIds(pool, post.id);
}

// ── Postings (administrator) ────────────────────────────────────────────────
async function validateCostJob(q: Q, companyId: string, costJobId: unknown) {
  if (costJobId == null) return;
  const r = await q.query(`SELECT 1 FROM jobs WHERE id = $1 AND company_id = $2`, [costJobId, companyId]);
  if (!r.rows.length) fail(400, "Invalid cost job");
}

function postParams(cols: string[], values: Record<string, unknown>) {
  return cols.map((k) => (JSON_POST_COLUMNS.has(k) ? JSON.stringify(values[k] ?? []) : values[k]));
}

/**
 * Create a draft. The administrator chooses Contractor Work or Employee
 * Position first (workerClassification) and then the schedule; the
 * classification-dependent columns are derived from those two choices and the
 * declaration is stamped with who made it and when.
 */
export function createPost(deps: JobBoardDeps, actor: JobBoardActor, companyId: string, body: Record<string, unknown>) {
  return run(async () => {
    await requireManage(actor, companyId, "Company not found");
    await requireGate(deps, companyId);
    const n = normalizePostInput(body, { partial: false });
    if (!n.ok) fail(n.status, n.message);
    const values = derivePostDefaults((n as any).values) as Record<string, unknown>;
    const merged = { work_location_type: "onsite", visibility: "all_eligible", eligible_groups: [], required_skills: [], filled_count: 0, currency: "USD", ...values };
    const shape = validatePostShape(merged, { forPublish: false, now: deps.now?.() });
    if (!shape.ok) fail(shape.status, shape.message);
    const tenantId = await deps.tenantIdForCompany(companyId);
    return tx(deps.pool, async (c) => {
      await validateCostJob(c, companyId, values.cost_job_id);
      const cols = Object.keys(values);
      const ins = await c.query(
        `INSERT INTO job_posts (tenant_id, company_id, created_by_user_id, classification_declared_by_user_id${cols.map((k) => ", " + k).join("")})
         VALUES ($1, $2, $3, $3${cols.map((_, i) => `, $${i + 4}`).join("")}) RETURNING *`,
        [tenantId, companyId, actor.userId, ...postParams(cols, values)],
      );
      const post = ins.rows[0];
      await event(c, { post, type: "post_created", newStatus: "draft", actorUserId: actor.userId, details: { fields: (n as any).fields } });
      await event(c, {
        post, type: "classification_declared", newStatus: "draft", actorUserId: actor.userId,
        details: { workerClassification: post.worker_classification, opportunityType: post.opportunity_type, scheduleType: post.schedule_type,
          employmentType: post.employment_type, indicators: employmentIndicators(post) },
      });
      return { status: 201, body: projectPostForAdmin(post) };
    });
  });
}

export function listPostsForAdmin(deps: JobBoardDeps, actor: JobBoardActor, companyId: string, opts: { status?: string; classification?: string } = {}) {
  return run(async () => {
    await requireManage(actor, companyId, "Company not found");
    const status = opts.status && opts.status !== "all" ? opts.status : null;
    const cls = opts.classification === "contractor" || opts.classification === "employee" ? opts.classification : null;
    const r = await deps.pool.query(
      `SELECT p.*, CASE WHEN p.worker_classification = 'contractor' THEN (
          SELECT json_build_object(
            'kind', 'proposals',
            'total', count(*) FILTER (WHERE b.revision_number > 0),
            'awaitingReview', count(*) FILTER (WHERE b.status IN ('submitted','under_review')),
            'shortlisted', count(*) FILTER (WHERE b.status = 'shortlisted'),
            'filled', count(*) FILTER (WHERE b.status IN ('awarded','converted_to_proposal','converted_to_contract')))
          FROM contractor_job_bids b WHERE b.job_post_id = p.id)
        ELSE (
          SELECT json_build_object(
            'kind', 'applications',
            'total', count(*) FILTER (WHERE a.submitted_at IS NOT NULL),
            'awaitingReview', count(*) FILTER (WHERE a.status IN ('submitted','under_review')),
            'shortlisted', count(*) FILTER (WHERE a.status IN ('interviewing','offer_extended')),
            'filled', count(*) FILTER (WHERE a.status = 'hired'))
          FROM employment_applications a WHERE a.job_post_id = p.id) END AS submission_counts
         FROM job_posts p
        WHERE p.company_id = $1
          AND ($2::text IS NULL OR p.status = $2)
          AND ($2::text IS NOT NULL OR $3::boolean OR p.status <> 'archived')
          AND ($4::text IS NULL OR p.worker_classification = $4)
        ORDER BY p.updated_at DESC NULLS LAST LIMIT 500`,
      [companyId, status, opts.status === "all", cls],
    );
    return { body: r.rows.map(projectPostForAdmin) };
  });
}

export function getPost(deps: JobBoardDeps, actor: JobBoardActor, id: string) {
  return run(async () => {
    const post = await loadPost(deps, deps.pool, id);
    const attachments = await deps.pool.query(
      `SELECT id, file_name, content_type, file_size, created_at FROM job_post_attachments
        WHERE job_post_id = $1 AND bid_id IS NULL AND removed_at IS NULL ORDER BY created_at`, [post.id]);
    const att = attachments.rows.map((a: any) => ({ id: a.id, fileName: a.file_name, contentType: a.content_type, fileSize: a.file_size, createdAt: a.created_at }));
    const screening = post.worker_classification === "employee"
      ? (await deps.pool.query(
          `SELECT id, prompt, answer_type, options, required, position FROM job_screening_questions
            WHERE job_post_id = $1 AND archived_at IS NULL ORDER BY position, created_at`, [post.id])).rows
          .map((q: any) => ({ id: q.id, prompt: q.prompt, answerType: q.answer_type, options: q.options ?? [], required: q.required, position: q.position }))
      : [];
    if (await canManage(actor, post.company_id)) {
      return { body: { ...projectPostForAdmin(post), attachments: att, screeningQuestions: screening, viewer: "admin" } };
    }
    if (!actor.worker && actor.applicant) {
      const mine = await deps.pool.query(
        `SELECT * FROM employment_applications WHERE job_post_id = $1 AND applicant_user_id = $2 ORDER BY (status = 'withdrawn'), updated_at DESC LIMIT 1`,
        [post.id, actor.userId]);
      const visible = await applicantCanSeePost(deps.pool, post, actor.applicant);
      if (!visible && !mine.rows[0]) fail(404, NOT_FOUND_POST);
      const g = await deps.tenantGate(post.company_id).catch(() => ({ allowed: false }));
      if (!g.allowed && !mine.rows[0]) fail(404, NOT_FOUND_POST);
      const company = await deps.pool.query(`SELECT name FROM companies WHERE id = $1`, [post.company_id]);
      return { body: {
        ...projectPostForWorker({ ...post, company_name: company.rows[0]?.name }), attachments: att, screeningQuestions: screening,
        acceptingSubmissions: visible && g.allowed && submissionsOpen(post, deps.now?.()).ok, viewer: "worker",
        myApplication: mine.rows[0] ? projectApplicationForApplicant(mine.rows[0]) : null, myBid: null,
      } };
    }
    const who = actor.worker;
    if (!who) fail(404, NOT_FOUND_POST);
    const vis = await workerCanSeePost(deps.pool, post, who, actor.userId);
    if (!vis.eligible && !vis.hasBid) fail(404, NOT_FOUND_POST);
    if (!vis.hasBid) {
      const g = await deps.tenantGate(post.company_id).catch(() => ({ allowed: false }));
      if (!g.allowed) fail(404, NOT_FOUND_POST);
    }
    const company = await deps.pool.query(`SELECT name FROM companies WHERE id = $1`, [post.company_id]);
    const accepting = submissionsOpen(post, deps.now?.()).ok && vis.eligible;
    const base = { ...projectPostForWorker({ ...post, company_name: company.rows[0]?.name }), attachments: att, acceptingSubmissions: accepting, viewer: "worker" };
    if (post.worker_classification === "employee") {
      const mine = await deps.pool.query(
        `SELECT * FROM employment_applications WHERE job_post_id = $1 AND applicant_user_id = $2 ORDER BY (status = 'withdrawn'), updated_at DESC LIMIT 1`,
        [post.id, actor.userId]);
      return { body: { ...base, screeningQuestions: screening, myApplication: mine.rows[0] ? projectApplicationForApplicant(mine.rows[0]) : null, myBid: null } };
    }
    const mine = await deps.pool.query(
      `SELECT * FROM contractor_job_bids WHERE job_post_id = $1 AND contractor_id = $2 ORDER BY (status = 'withdrawn'), updated_at DESC LIMIT 1`,
      [post.id, who!.workerId]);
    return { body: { ...base, myBid: mine.rows[0] ? projectBidForContractor(mine.rows[0]) : null, myApplication: null } };
  });
}

export function updatePost(deps: JobBoardDeps, actor: JobBoardActor, id: string, body: Record<string, unknown>) {
  return run(async () => {
    const n = normalizePostInput(body, { partial: true });
    if (!n.ok) fail(n.status, n.message);
    const values = { ...((n as any).values as Record<string, unknown>) };
    const fields = [...((n as any).fields as PostField[])];
    if (!fields.length) fail(400, "No editable fields supplied");
    const acknowledge = body?.acknowledgeClassification === true;
    const out = await tx(deps.pool, async (c) => {
      const post = await loadPost(deps, c, id, "FOR UPDATE");
      await requireManage(actor, post.company_id, NOT_FOUND_POST);
      await requireGate(deps, post.company_id);
      const edit = decidePostEdit(post.status);
      if (!edit.ok) fail(edit.status, edit.message);
      if ("worker_classification" in values) {
        const cc = decideClassificationChange(post, String(values.worker_classification));
        if (!cc.ok) fail(cc.status, cc.message);
      }
      if ("cost_job_id" in values) await validateCostJob(c, post.company_id, values.cost_job_id);
      // Keep the classification-dependent columns consistent with the edit.
      const fix = reconcileClassificationColumns({ ...post, ...values });
      for (const [col, v] of Object.entries(fix)) {
        values[col] = v;
        const f = (Object.keys(POST_FIELD_COLUMNS) as PostField[]).find((k) => POST_FIELD_COLUMNS[k] === col);
        if (f && !fields.includes(f)) fields.push(f);
      }
      const merged = { ...post, ...values };
      const shape = validatePostShape(merged, { forPublish: post.status === "published", now: deps.now?.() });
      if (!shape.ok) fail(shape.status, shape.message);

      const changed: Record<string, { from: unknown; to: unknown }> = {};
      for (const f of fields) {
        const col = POST_FIELD_COLUMNS[f];
        const isDateCol = col === "start_date" || col === "end_date";
        const before = isDateCol ? (dateOnlyString(post[col]) ?? "") : normalizeForCompare(post[col]);
        const after = isDateCol ? (dateOnlyString(values[col]) ?? "") : normalizeForCompare(values[col]);
        if (before !== after) changed[f] = { from: post[col] ?? null, to: values[col] ?? null };
      }
      const changedFields = Object.keys(changed) as PostField[];
      if (!changedFields.length) return { post, material: [] as string[] };

      // A live contractor posting that gains a new employment indicator must be re-acknowledged.
      const indicators = employmentIndicators(merged);
      const needsAck = post.status !== "draft" && hasUnacknowledgedIndicators(indicators, post.classification_indicators);
      if (needsAck && !acknowledge) {
        fail(409, "This change makes the contractor work resemble employment. Review the classification indicators and confirm to continue.");
      }

      const cols = changedFields.map((f) => POST_FIELD_COLUMNS[f]);
      const ackSql = needsAck ? `, classification_indicators = $${cols.length + 2}::jsonb, classification_acknowledged_by_user_id = $${cols.length + 3}, classification_acknowledged_at = now()` : "";
      const classSql = changedFields.includes("workerClassification")
        ? `, classification_declared_by_user_id = $${cols.length + (needsAck ? 4 : 2)}, classification_declared_at = now(), classification_indicators = '[]'::jsonb, classification_acknowledged_by_user_id = NULL, classification_acknowledged_at = NULL`
        : "";
      const params: unknown[] = [post.id, ...postParams(cols, values)];
      if (needsAck) params.push(JSON.stringify(indicators), actor.userId);
      if (classSql) params.push(actor.userId);
      const upd = await c.query(
        `UPDATE job_posts SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(", ")}${ackSql}${classSql}, updated_at = now() WHERE id = $1 RETURNING *`,
        params,
      );
      const after = upd.rows[0];
      const material = changedFields.filter((f) => MATERIAL_POST_FIELDS.has(f));
      await event(c, { post, type: "post_updated", oldStatus: post.status, newStatus: post.status, actorUserId: actor.userId, details: { changed } });
      const classFields: PostField[] = ["workerClassification", "opportunityType", "scheduleType", "employmentType"];
      if (changedFields.some((f) => classFields.includes(f))) {
        await event(c, {
          post, type: "classification_changed", oldStatus: post.status, newStatus: post.status, actorUserId: actor.userId,
          details: {
            from: { workerClassification: post.worker_classification, opportunityType: post.opportunity_type, scheduleType: post.schedule_type, employmentType: post.employment_type },
            to: { workerClassification: after.worker_classification, opportunityType: after.opportunity_type, scheduleType: after.schedule_type, employmentType: after.employment_type },
            indicators,
          },
        });
      }
      if (needsAck) {
        await event(c, { post, type: "classification_indicators_acknowledged", oldStatus: post.status, newStatus: post.status, actorUserId: actor.userId, details: { indicators } });
      }
      if (edit.audited && material.length) {
        await event(c, { post, type: "post_material_change", oldStatus: post.status, newStatus: post.status, actorUserId: actor.userId, details: { fields: material } });
      }
      return { post: after, material: edit.audited ? material : [] };
    });
    if (out.material.length) {
      await notifyWorkers(deps.pool, await activeCandidateWorkerIds(deps.pool, out.post), {
        companyId: out.post.company_id, type: "job_post_changed", title: `Job posting updated: ${out.post.title}`,
        body: out.post.worker_classification === "employee"
          ? "A position you applied for has changed. Review the updated details."
          : "The posting you sent a proposal for has changed. Review the updated details and revise your proposal if needed.",
        entityType: "job_post", entityId: out.post.id,
      });
    }
    return { body: projectPostForAdmin(out.post) };
  });
}

function normalizeForCompare(v: unknown): string {
  if (v == null || v === "") return "";
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v) || typeof v === "object") return JSON.stringify(v);
  const s = String(v);
  if (/^-?\d+(\.\d+)?$/.test(s)) return String(Number(s));
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return new Date(s).toISOString();
  return s;
}

export function transitionPost(
  deps: JobBoardDeps, actor: JobBoardActor, id: string, action: PostAction,
  opts: { reason?: string; acknowledgeClassification?: boolean } = {},
) {
  return run(async () => {
    const out = await tx(deps.pool, async (c) => {
      const post = await loadPost(deps, c, id, "FOR UPDATE");
      await requireManage(actor, post.company_id, NOT_FOUND_POST);
      const d = decidePostTransition(post.status, action);
      if (!d.ok) fail(d.status, d.message);
      const to = (d as any).to as string;
      let ackIndicators: string[] | null = null;
      if (action === "publish" || action === "reopen") {
        await requireGate(deps, post.company_id);
        const shape = validatePostShape(post, { forPublish: true, now: deps.now?.() });
        if (!shape.ok) fail(shape.status, shape.message);
        const max = effectiveOpenings(post);
        if (max != null && Number(post.filled_count) >= max) fail(409, "Every opening on this posting is filled — add openings before reopening");
        const today = isoDate(deps.now?.() ?? new Date());
        if (post.opportunity_type === "recurring_work" && post.end_date && String(isoDateOf(post.end_date)) < today) {
          fail(409, "This posting's end date has passed — extend it before reopening");
        }
        const indicators = employmentIndicators(post);
        if (hasUnacknowledgedIndicators(indicators, post.classification_indicators)) {
          if (opts.acknowledgeClassification !== true) {
            fail(409, "This contractor work resembles employment (" + indicators.join(", ") + "). Confirm the classification to publish.");
          }
          ackIndicators = indicators;
        }
      }
      const reason = opts.reason ? String(opts.reason).slice(0, 500) : null;
      const upd = await c.query(
        `UPDATE job_posts SET status = $2,
            published_at = CASE WHEN $2 = 'published' AND published_at IS NULL THEN now() ELSE published_at END,
            closed_at    = CASE WHEN $2 = 'closed' THEN now() WHEN $2 = 'published' THEN NULL ELSE closed_at END,
            close_reason = CASE WHEN $2 = 'closed' THEN COALESCE($3, 'closed_by_admin') WHEN $2 = 'published' THEN NULL ELSE close_reason END,
            archived_at  = CASE WHEN $2 = 'archived' THEN now() ELSE archived_at END,
            classification_indicators = CASE WHEN $4::jsonb IS NOT NULL THEN $4::jsonb ELSE classification_indicators END,
            classification_acknowledged_by_user_id = CASE WHEN $4::jsonb IS NOT NULL THEN $5 ELSE classification_acknowledged_by_user_id END,
            classification_acknowledged_at = CASE WHEN $4::jsonb IS NOT NULL THEN now() ELSE classification_acknowledged_at END,
            updated_at = now()
          WHERE id = $1 RETURNING *`,
        [post.id, to, reason, ackIndicators ? JSON.stringify(ackIndicators) : null, actor.userId],
      );
      if (ackIndicators) {
        await event(c, { post, type: "classification_indicators_acknowledged", oldStatus: post.status, newStatus: to, actorUserId: actor.userId,
          details: { workerClassification: post.worker_classification, indicators: ackIndicators } });
      }
      await event(c, { post, type: `post_${action === "reopen" ? "reopened" : to}`, oldStatus: post.status, newStatus: to, actorUserId: actor.userId,
        details: { workerClassification: post.worker_classification, ...(reason ? { reason } : {}) } });
      return { before: post, post: upd.rows[0] };
    });
    if (action === "publish" && !out.before.published_at) {
      await notifyWorkers(deps.pool, await eligibleWorkerIds(deps.pool, out.post), {
        companyId: out.post.company_id, type: "job_published", title: `New ${out.post.worker_classification === "employee" ? "position" : "job"} posted: ${out.post.title}`,
        body: out.post.worker_classification === "employee" ? "A new employee position is open for applications." : "New contractor work is open for proposals.",
        entityType: "job_post", entityId: out.post.id,
      });
    }
    if (out.post.status === "closed") {
      await notifyWorkers(deps.pool, await activeCandidateWorkerIds(deps.pool, out.post), {
        companyId: out.post.company_id, type: "job_closed", title: `Job posting closed: ${out.post.title}`,
        body: "This posting is no longer accepting submissions.", entityType: "job_post", entityId: out.post.id,
      });
    }
    return { body: projectPostForAdmin(out.post) };
  });
}

function isoDateOf(v: unknown): string {
  return dateOnlyString(v) ?? "";
}

/** Full audit trail for a posting: posting events + bid events + application status events (admin only). */
export function listPostEvents(deps: JobBoardDeps, actor: JobBoardActor, id: string) {
  return run(async () => {
    const post = await loadPost(deps, deps.pool, id);
    await requireManage(actor, post.company_id, NOT_FOUND_POST);
    const r = await deps.pool.query(
      `SELECT id, NULL::varchar AS bid_id, NULL::varchar AS application_id, event_type, old_status, new_status, actor_user_id, actor_worker_id, details, created_at
         FROM job_post_events WHERE job_post_id = $1 AND company_id = $2
       UNION ALL
       SELECT id, bid_id, NULL, event_type, old_status, new_status, actor_user_id, actor_worker_id, details, created_at
         FROM contractor_job_bid_events WHERE job_post_id = $1 AND company_id = $2
       UNION ALL
       SELECT id, NULL, application_id, event_type, old_status, new_status, actor_user_id, NULL, details, created_at
         FROM employment_application_events WHERE job_post_id = $1 AND company_id = $2
       ORDER BY created_at, id`,
      [post.id, post.company_id]);
    return {
      body: r.rows.map((e: any) => ({
        id: e.id, bidId: e.bid_id, applicationId: e.application_id, eventType: e.event_type, oldStatus: e.old_status, newStatus: e.new_status,
        actorUserId: e.actor_user_id, actorWorkerId: e.actor_worker_id, details: e.details, createdAt: e.created_at,
      })),
    };
  });
}

// ── Worker discovery (both paths) ───────────────────────────────────────────
export interface AvailableFilters {
  opportunityType?: string; scheduleType?: string; classification?: string; workLocationType?: string; compensationType?: string;
}

/**
 * Published postings this worker may see: contractor work (contractors only)
 * and employee positions (any active worker of the company). Never includes
 * any other candidate's data.
 */
export function listAvailablePosts(deps: JobBoardDeps, actor: JobBoardActor, filters: AvailableFilters = {}) {
  return run(async () => {
    if (!actor.worker && actor.applicant) return { body: await listApplicantPosts(deps, actor, actor.applicant, filters) };
    const who = requireWorker(actor);
    const g = await deps.tenantGate(who.companyId!).catch(() => ({ allowed: false }));
    if (!g.allowed) return { body: [] };
    const f = (v: unknown) => (typeof v === "string" && v && v !== "all" ? v.slice(0, 40) : null);
    const r = await deps.pool.query(
      `SELECT p.*, c.name AS company_name,
              b.id AS my_bid_id, b.status AS my_bid_status,
              a.id AS my_application_id, a.status AS my_application_status,
              EXISTS (SELECT 1 FROM contractor_job_invitations i WHERE i.job_post_id = p.id AND i.contractor_id = $2 AND i.status = 'invited') AS invited
         FROM job_posts p
         JOIN companies c ON c.id = p.company_id
         LEFT JOIN contractor_job_bids b ON b.job_post_id = p.id AND b.contractor_id = $2 AND b.status <> 'withdrawn'
         LEFT JOIN employment_applications a ON a.job_post_id = p.id AND a.applicant_user_id = $3 AND a.status <> 'withdrawn'
        WHERE (p.company_id = $1 OR (
          $9::boolean AND p.worker_classification = 'contractor' AND p.tenant_id IS NOT NULL
          AND COALESCE(to_jsonb(p)->>'contractor_audience', 'tenant') = 'tenant'
          AND (SELECT count(*) FROM (
            SELECT tc.company_id FROM tenant_companies tc
            WHERE tc.company_id IN ($1, p.company_id)
            GROUP BY tc.company_id
            HAVING count(DISTINCT tc.tenant_id) = 1 AND bool_and(tc.tenant_id = p.tenant_id)
          ) AS members) = 2
        )) AND p.status = 'published'
          AND ($4::text IS NULL OR p.opportunity_type = $4)
          AND ($5::text IS NULL OR p.schedule_type = $5)
          AND ($6::text IS NULL OR p.worker_classification = $6)
          AND ($7::text IS NULL OR p.work_location_type = $7)
          AND ($8::text IS NULL OR p.compensation_type = $8)
        ORDER BY p.application_deadline NULLS LAST, p.published_at DESC LIMIT 500`,
      [who.companyId, who.workerId, actor.userId, f(filters.opportunityType), f(filters.scheduleType), f(filters.classification),
        f(filters.workLocationType), f(filters.compensationType), who.workerType === "contractor"],
    );
    const now = deps.now?.() ?? new Date();
    const rows = [];
    for (const p of r.rows) {
      if (p.tenant_id && (await deps.tenantIdForCompany(p.company_id)) !== p.tenant_id) continue;
      if (!workerEligibleForPost(p, { ...who, companyId: p.company_id }, p.invited)) continue;
      if (p.company_id !== who.companyId) {
        const gate = await deps.tenantGate(p.company_id).catch(() => ({ allowed: false }));
        if (!gate.allowed) continue;
      }
      const open = submissionsOpen(p, now).ok;
      const mineId = p.worker_classification === "employee" ? p.my_application_id : p.my_bid_id;
      if (!open && !mineId) continue;
      rows.push({
        ...projectPostForWorker(p), acceptingSubmissions: open, invited: p.worker_classification === "contractor" ? p.invited : false,
        myBidId: p.worker_classification === "contractor" ? p.my_bid_id : null,
        myBidStatus: p.worker_classification === "contractor" ? p.my_bid_status : null,
        myApplicationId: p.worker_classification === "employee" ? p.my_application_id : null,
        myApplicationStatus: p.worker_classification === "employee" ? p.my_application_status : null,
      });
    }
    return { body: rows };
  });
}

/** Employee postings visible to an applicant identity (never contractor work). */
async function listApplicantPosts(deps: JobBoardDeps, actor: JobBoardActor, a: ApplicantIdentity, filters: AvailableFilters) {
  const g = await deps.tenantGate(a.companyId).catch(() => ({ allowed: false }));
  if (!g.allowed) return [];
  if (filters.classification && filters.classification !== "all" && filters.classification !== "employee") return [];
  const f = (v: unknown) => (typeof v === "string" && v && v !== "all" ? v.slice(0, 40) : null);
  const r = await deps.pool.query(
    `SELECT p.*, c.name AS company_name, ap.id AS my_application_id, ap.status AS my_application_status
       FROM job_posts p JOIN companies c ON c.id = p.company_id
       LEFT JOIN employment_applications ap ON ap.job_post_id = p.id AND ap.applicant_user_id = $3 AND ap.status <> 'withdrawn'
      WHERE ${APPLICANT_VISIBLE_SQL}
        AND ($4::text IS NULL OR p.opportunity_type = $4) AND ($5::text IS NULL OR p.schedule_type = $5)
        AND ($6::text IS NULL OR p.work_location_type = $6) AND ($7::text IS NULL OR p.compensation_type = $7)
      ORDER BY p.application_deadline NULLS LAST, p.published_at DESC LIMIT 500`,
    [a.companyId, a.applicantId, actor.userId, f(filters.opportunityType), f(filters.scheduleType), f(filters.workLocationType), f(filters.compensationType)]);
  const now = deps.now?.() ?? new Date();
  const rows = [];
  for (const p of r.rows) {
    if (p.tenant_id && p.tenant_id !== a.tenantId) continue;
    const open = submissionsOpen(p, now).ok;
    if (!open && !p.my_application_id) continue;
    rows.push({ ...projectPostForWorker(p), acceptingSubmissions: open, invited: false, myBidId: null, myBidStatus: null,
      myApplicationId: p.my_application_id, myApplicationStatus: p.my_application_status });
  }
  return rows;
}

// ── Contractor proposals (bids) ─────────────────────────────────────────────
const BILLING_FREQUENCIES = new Set(["weekly", "biweekly", "monthly", "quarterly", "annually"]);
/** Pricing model the award carries from the bid (and the posting's recurrence) onto the proposal. */
export function proposalPricingFromBid(bid: any, post: any): { pricingType: "fixed" | "hourly" | "recurring" | "custom"; hourlyRate: string | null; billingFrequency: string | null } {
  const rt = String(bid.rate_type ?? "").toLowerCase();
  const pricingType = rt === "hourly" || rt === "recurring" || rt === "custom" ? rt : "fixed";
  const freq = String(post.recurrence_frequency ?? "").toLowerCase();
  return {
    pricingType: pricingType as any,
    hourlyRate: pricingType === "hourly" && bid.hourly_rate != null ? Number(bid.hourly_rate).toFixed(2) : null,
    billingFrequency: pricingType === "recurring" && BILLING_FREQUENCIES.has(freq) ? freq : null,
  };
}
let pricingColumnsKnown: boolean | null = null;
async function hasProposalPricingColumns(q: Q): Promise<boolean> {
  if (pricingColumnsKnown) return true;
  const r = await q.query(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'contractor_proposals' AND column_name IN ('pricing_type','hourly_rate','billing_frequency')`);
  pricingColumnsKnown = r.rows[0]?.n === 3 ? true : null;
  return !!pricingColumnsKnown;
}

const MY_BID_SCOPE = `WHERE b.contractor_id = $1
          AND (b.company_id = $2 OR (b.tenant_id IS NOT NULL AND (
            SELECT count(*) FROM (
              SELECT tc.company_id FROM tenant_companies tc WHERE tc.company_id IN ($2, b.company_id)
               GROUP BY tc.company_id HAVING count(DISTINCT tc.tenant_id) = 1 AND bool_and(tc.tenant_id = b.tenant_id)
            ) AS m) = 2))`;

export function listMyBids(deps: JobBoardDeps, actor: JobBoardActor) {
  return run(async () => {
    const who = requireContractor(actor);
    const r = await deps.pool.query(
      `SELECT b.*, p.title AS job_title, p.status AS job_status
              , c.name AS company_name
         FROM contractor_job_bids b JOIN job_posts p ON p.id = b.job_post_id AND p.company_id = b.company_id
         JOIN companies c ON c.id = b.company_id
        ${MY_BID_SCOPE}
        ORDER BY b.updated_at DESC NULLS LAST LIMIT 500`,
      [who.workerId, who.companyId],
    );
    return { body: r.rows.map((b: any) => ({ ...projectBidForContractor(b), companyId: b.company_id, companyName: b.company_name })) };
  });
}

async function assertContractorMayBid(deps: JobBoardDeps, c: PoolClient, post: any, who: WorkerIdentity) {
  if (!who.companyId) fail(404, NOT_FOUND_POST);
  requireContractorPost(post);
  if (!(await crossCompanyContractorAllowed(c, post, who))) fail(404, NOT_FOUND_POST);
  const invited = await isInvited(c, post.id, who.workerId);
  if (!workerEligibleForPost({ ...post, status: "published" }, { ...who, companyId: post.company_id }, invited)) fail(404, NOT_FOUND_POST);
  const open = submissionsOpen(post, deps.now?.());
  if (!open.ok) fail(open.status, open.message);
  await requireGate(deps, post.company_id);
}

export function createBid(deps: JobBoardDeps, actor: JobBoardActor, postId: string, body: Record<string, unknown>) {
  return run(async () => {
    const who = requireContractor(actor);
    const n = normalizeBidInput(body);
    if (!n.ok) fail(n.status, n.message);
    const values = (n as any).values as Record<string, unknown>;
    return tx(deps.pool, async (c) => {
      const post = await loadPost(deps, c, postId, "FOR SHARE");
      await assertContractorMayBid(deps, c, post, who);
      const existing = await c.query(`SELECT id, status FROM contractor_job_bids WHERE job_post_id = $1 AND contractor_id = $2 AND status <> 'withdrawn'`, [post.id, who.workerId]);
      if (existing.rows.length) fail(409, "You already have a bid on this posting — revise it instead");
      const cols = Object.keys(values);
      const ins = await c.query(
        `INSERT INTO contractor_job_bids (tenant_id, company_id, job_post_id, contractor_id, submitted_by_user_id, status${cols.map((k) => ", " + k).join("")})
         VALUES ($1,$2,$3,$4,$5,'draft'${cols.map((_, i) => `, $${i + 6}`).join("")}) RETURNING *`,
        [post.tenant_id, post.company_id, post.id, who.workerId, actor.userId, ...cols.map((k) => values[k])],
      );
      const bid = ins.rows[0];
      await event(c, { post, bidId: bid.id, type: "bid_created", newStatus: "draft", actorUserId: actor.userId, actorWorkerId: who.workerId });
      return { status: 201, body: projectBidForContractor(bid) };
    });
  });
}

export function updateBid(deps: JobBoardDeps, actor: JobBoardActor, bidId: string, body: Record<string, unknown>) {
  return run(async () => {
    const who = requireContractor(actor);
    const n = normalizeBidInput(body);
    if (!n.ok) fail(n.status, n.message);
    const values = (n as any).values as Record<string, unknown>;
    const cols = Object.keys(values);
    if (!cols.length) fail(400, "No editable fields supplied");
    const out = await tx(deps.pool, async (c) => {
      const peek = await loadBid(deps, c, bidId);
      await requireOwnBid(c, peek, who);
      const post = await loadPost(deps, c, peek.job_post_id, "FOR SHARE");
      const bid = await loadBid(deps, c, bidId, "FOR UPDATE");
      await requireOwnBid(c, bid, who);
      if (!bidIsContractorEditable(bid.status)) fail(409, `A ${bid.status.replace(/_/g, " ")} bid cannot be edited`);
      await assertContractorMayBid(deps, c, post, who);

      const isRevision = bid.status === "submitted" || bid.status === "under_review";
      if (isRevision) {
        const merged = { ...bid, ...values };
        const v = validateBidForSubmit(merged);
        if (!v.ok) fail(v.status, v.message);
        const d = decideBidTransition(bid.status, "revise");
        if (!d.ok) fail(d.status, d.message);
      }
      const upd = await c.query(
        `UPDATE contractor_job_bids SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(", ")},
            ${isRevision ? "status = 'submitted', revision_number = revision_number + 1, submitted_at = now(), submitted_by_user_id = $" + (cols.length + 2) + "," : ""}
            updated_at = now()
          WHERE id = $1 RETURNING *`,
        isRevision ? [bid.id, ...cols.map((k) => values[k]), actor.userId] : [bid.id, ...cols.map((k) => values[k])],
      );
      const after = upd.rows[0];
      if (isRevision) {
        await snapshotBid(c, after, actor.userId);
        await event(c, { post, bidId: bid.id, type: "bid_revised", oldStatus: bid.status, newStatus: after.status, actorUserId: actor.userId, actorWorkerId: who.workerId, details: { revisionNumber: after.revision_number, fields: cols } });
      } else {
        await event(c, { post, bidId: bid.id, type: "bid_draft_updated", oldStatus: bid.status, newStatus: bid.status, actorUserId: actor.userId, actorWorkerId: who.workerId, details: { fields: cols } });
      }
      return { post, bid: after, isRevision };
    });
    if (out.isRevision) {
      await notifyCompanyAdmins(deps.pool, {
        companyId: out.post.company_id, type: "job_bid_revised", title: `Bid revised: ${out.post.title}`,
        body: "A contractor revised their bid.", entityType: "job_post", entityId: out.post.id, actionUrl: PROPOSAL_QUEUE_URL,
      });
    }
    return { body: projectBidForContractor(out.bid) };
  });
}

export function submitBid(deps: JobBoardDeps, actor: JobBoardActor, bidId: string) {
  return run(async () => {
    const who = requireContractor(actor);
    const out = await tx(deps.pool, async (c) => {
      const peek = await loadBid(deps, c, bidId);
      await requireOwnBid(c, peek, who);
      const post = await loadPost(deps, c, peek.job_post_id, "FOR SHARE");
      const bid = await loadBid(deps, c, bidId, "FOR UPDATE");
      await requireOwnBid(c, bid, who);
      const d = decideBidTransition(bid.status, "submit");
      if (!d.ok) fail(d.status, d.message);
      await assertContractorMayBid(deps, c, post, who);
      const v = validateBidForSubmit(bid);
      if (!v.ok) fail(v.status, v.message);
      const upd = await c.query(
        `UPDATE contractor_job_bids SET status = 'submitted', revision_number = revision_number + 1, submitted_at = now(),
            submitted_by_user_id = $2, updated_at = now() WHERE id = $1 RETURNING *`,
        [bid.id, actor.userId]);
      const after = upd.rows[0];
      await snapshotBid(c, after, actor.userId);
      await event(c, { post, bidId: bid.id, type: bid.status === "revision_requested" ? "bid_resubmitted" : "bid_submitted", oldStatus: bid.status, newStatus: "submitted", actorUserId: actor.userId, actorWorkerId: who.workerId, details: { revisionNumber: after.revision_number } });
      return { post, bid: after, resubmitted: bid.status === "revision_requested" };
    });
    await notifyCompanyAdmins(deps.pool, {
      companyId: out.post.company_id, type: out.resubmitted ? "job_bid_revised" : "job_bid_submitted",
      title: `${out.resubmitted ? "Revised bid" : "New bid"}: ${out.post.title}`, body: "A contractor submitted a proposal for review.",
      entityType: "job_post", entityId: out.post.id, actionUrl: PROPOSAL_QUEUE_URL,
    });
    return { body: projectBidForContractor(out.bid) };
  });
}

export function withdrawBid(deps: JobBoardDeps, actor: JobBoardActor, bidId: string) {
  return run(async () => {
    const who = requireContractor(actor);
    const out = await tx(deps.pool, async (c) => {
      const peek = await loadBid(deps, c, bidId);
      await requireOwnBid(c, peek, who);
      const post = await loadPost(deps, c, peek.job_post_id, "FOR SHARE");
      const bid = await loadBid(deps, c, bidId, "FOR UPDATE");
      await requireOwnBid(c, bid, who);
      const d = decideBidTransition(bid.status, "withdraw");
      if (!d.ok) fail(d.status, d.message);
      const upd = await c.query(`UPDATE contractor_job_bids SET status = 'withdrawn', withdrawn_at = now(), updated_at = now() WHERE id = $1 RETURNING *`, [bid.id]);
      await event(c, { post, bidId: bid.id, type: "bid_withdrawn", oldStatus: bid.status, newStatus: "withdrawn", actorUserId: actor.userId, actorWorkerId: who.workerId });
      return { post, bid: upd.rows[0], wasVisible: bidVisibleToAdmin(bid) };
    });
    if (out.wasVisible) {
      await notifyCompanyAdmins(deps.pool, {
        companyId: out.post.company_id, type: "job_bid_withdrawn", title: `Bid withdrawn: ${out.post.title}`,
        entityType: "job_post", entityId: out.post.id, actionUrl: PROPOSAL_QUEUE_URL,
      });
    }
    return { body: projectBidForContractor(out.bid) };
  });
}

export function listBidVersions(deps: JobBoardDeps, actor: JobBoardActor, bidId: string) {
  return run(async () => {
    const bid = await loadBid(deps, deps.pool, bidId);
    if (!((await canManage(actor, bid.company_id)) && bidVisibleToAdmin(bid))) {
      if (!actor.worker) fail(404, NOT_FOUND_BID);
      await requireOwnBid(deps.pool, bid, actor.worker!);
    }
    const r = await deps.pool.query(
      `SELECT revision_number, snapshot, created_at FROM contractor_job_bid_versions WHERE bid_id = $1 AND company_id = $2 ORDER BY revision_number`,
      [bid.id, bid.company_id]);
    return { body: r.rows.map((v: any) => ({ revisionNumber: v.revision_number, snapshot: v.snapshot, createdAt: v.created_at })) };
  });
}

// ── Administrative review ───────────────────────────────────────────────────
export function listBidsForPost(deps: JobBoardDeps, actor: JobBoardActor, postId: string) {
  return run(async () => {
    const post = await loadPost(deps, deps.pool, postId);
    await requireManage(actor, post.company_id, NOT_FOUND_POST);
    const r = await deps.pool.query(
      `SELECT b.*, TRIM(COALESCE(w.first_name,'') || ' ' || COALESCE(w.last_name,'')) AS contractor_name,
              (SELECT count(*)::int FROM job_post_attachments a WHERE a.bid_id = b.id AND a.removed_at IS NULL) AS attachment_count
         FROM contractor_job_bids b JOIN workers w ON w.id = b.contractor_id
        WHERE b.job_post_id = $1 AND b.company_id = $2 AND b.revision_number > 0
        ORDER BY b.submitted_at NULLS LAST, b.created_at`,
      [post.id, post.company_id]);
    return { body: r.rows.map((b: any) => ({ ...projectBidForAdmin(b), attachmentCount: b.attachment_count })) };
  });
}

/**
 * Contractor Hub → Proposals: every submitted proposal the administrator may
 * review, across all postings (and, without `companyId`, across every company
 * they manage). Same rows, statuses and actions as listBidsForPost; unsent
 * drafts stay private. Each row carries its posting so it can be reviewed and
 * awarded without opening the job first.
 */
export function listBidsForReview(deps: JobBoardDeps, actor: JobBoardActor, opts: { companyId?: string | null } = {}) {
  return run(async () => {
    let companyIds: string[];
    if (opts.companyId) {
      await requireManage(actor, opts.companyId, "Company not found");
      companyIds = [opts.companyId];
    } else {
      const c = await deps.pool.query(`SELECT DISTINCT company_id FROM contractor_job_bids WHERE revision_number > 0`);
      companyIds = [];
      for (const row of c.rows) if (await canManage(actor, row.company_id)) companyIds.push(row.company_id);
    }
    if (!companyIds.length) return { body: [] };
    const tenantOf = new Map<string, string | null>();
    for (const id of companyIds) tenantOf.set(id, (await deps.tenantIdForCompany(id)) ?? null);
    const r = await deps.pool.query(
      `SELECT b.*, TRIM(COALESCE(w.first_name,'') || ' ' || COALESCE(w.last_name,'')) AS contractor_name, c.name AS company_name,
              p.title AS job_title, p.status AS job_status,
              (SELECT count(*)::int FROM job_post_attachments a WHERE a.bid_id = b.id AND a.removed_at IS NULL) AS attachment_count
         FROM contractor_job_bids b
         JOIN job_posts p ON p.id = b.job_post_id AND p.company_id = b.company_id
         JOIN workers w ON w.id = b.contractor_id
         JOIN companies c ON c.id = b.company_id
        WHERE b.company_id = ANY($1::varchar[]) AND b.revision_number > 0
        ORDER BY b.submitted_at DESC NULLS LAST, b.created_at DESC LIMIT 1000`,
      [companyIds]);
    // Same rule as loadBid: a row stamped with a tenant its company has left is unreachable.
    const bids = r.rows.filter((b: any) => !b.tenant_id || b.tenant_id === tenantOf.get(b.company_id));
    const posts = bids.length
      ? (await deps.pool.query(`SELECT * FROM job_posts WHERE id = ANY($1::varchar[])`, [Array.from(new Set(bids.map((b: any) => b.job_post_id)))])).rows
      : [];
    const postById = new Map(posts.map((p: any) => [p.id, projectPostForAdmin(p)]));
    return { body: bids.map((b: any) => ({
      ...projectBidForAdmin(b), attachmentCount: b.attachment_count, companyId: b.company_id, companyName: b.company_name,
      post: postById.get(b.job_post_id),
    })) };
  });
}

type ReviewAction = Extract<BidAction, "review" | "shortlist" | "request_revision" | "reject">;

export function reviewBid(deps: JobBoardDeps, actor: JobBoardActor, bidId: string, action: ReviewAction, opts: { note?: string } = {}) {
  return run(async () => {
    const note = opts.note ? String(opts.note).trim().slice(0, 4000) : null;
    if (action === "request_revision" && !note) fail(400, "Explain what the contractor should revise");
    const out = await tx(deps.pool, async (c) => {
      const peek = await loadBid(deps, c, bidId);
      await requireManage(actor, peek.company_id, NOT_FOUND_BID);
      const post = await loadPost(deps, c, peek.job_post_id, "FOR SHARE");
      const bid = await loadBid(deps, c, bidId, "FOR UPDATE");
      if (bid.company_id !== post.company_id || bid.job_post_id !== post.id) fail(404, NOT_FOUND_BID);
      const d = decideBidTransition(bid.status, action);
      if (!d.ok) fail(d.status, d.message);
      if (action !== "reject") await requireGate(deps, post.company_id);
      const to = (d as any).to as string;
      const upd = await c.query(
        `UPDATE contractor_job_bids SET status = $2, reviewed_at = now(), reviewed_by_user_id = $3,
            revision_request_note = CASE WHEN $2 = 'revision_requested' THEN $4 ELSE revision_request_note END,
            rejection_reason      = CASE WHEN $2 = 'rejected' THEN $4 ELSE rejection_reason END,
            updated_at = now()
          WHERE id = $1 RETURNING *`,
        [bid.id, to, actor.userId, note]);
      await event(c, { post, bidId: bid.id, type: `bid_${to}`, oldStatus: bid.status, newStatus: to, actorUserId: actor.userId, details: note ? { note } : null });
      return { post, bid: upd.rows[0], to };
    });
    const messages: Record<string, [string, string] | undefined> = {
      shortlisted: ["job_bid_shortlisted", `Your bid was shortlisted: ${out.post.title}`],
      revision_requested: ["job_bid_revision_requested", `Revision requested on your bid: ${out.post.title}`],
      rejected: ["job_bid_rejected", `Your bid was not selected: ${out.post.title}`],
    };
    const m = messages[out.to];
    if (m) {
      await notifyWorkers(deps.pool, [out.bid.contractor_id], {
        companyId: out.post.company_id, type: m[0], title: m[1],
        body: out.to === "revision_requested" ? "Open the job in Contractor Hub to see the requested changes." : undefined,
        entityType: "job_bid", entityId: out.bid.id,
      });
    }
    return { body: projectBidForAdmin(out.bid) };
  });
}

/**
 * Award a bid exactly once: the administrator's approval of the submitted terms.
 * One transaction creates the approved proposal and its draft contract in the
 * existing workflow, so an awarded bid never goes back to the contractor and
 * never waits without a contract. Sending for signature follows in the route.
 * Retries with the same Idempotency-Key return the original result; the
 * posting row lock serializes concurrent awards against award capacity, and
 * uq_contractor_proposals_job_bid_id backs "one proposal per bid" in the DB.
 */
export function awardBid(deps: JobBoardDeps, actor: JobBoardActor, bidId: string, idempotencyKey: string) {
  return run(async () => {
    const key = String(idempotencyKey ?? "").trim();
    if (!key || key.length > 255) fail(400, "An Idempotency-Key header (max 255 characters) is required to award a bid");
    const out = await tx(deps.pool, async (c) => {
      const peek = await loadBid(deps, c, bidId);
      await requireManage(actor, peek.company_id, NOT_FOUND_BID);
      const post = await loadPost(deps, c, peek.job_post_id, "FOR UPDATE");
      const bid = await loadBid(deps, c, bidId, "FOR UPDATE");
      if (bid.company_id !== post.company_id || bid.job_post_id !== post.id) fail(404, NOT_FOUND_BID);
      // A bid sent before its company joined a tenant has no tenant stamp. Company and posting
      // already match above, and loadPost/loadBid verified any stamp against the company's tenant.
      if (bid.tenant_id && bid.tenant_id !== post.tenant_id) fail(404, NOT_FOUND_BID);
      requireContractorPost(post);

      // Replay of this exact award.
      if (bid.award_idempotency_key === key) {
        return { replayed: true, post, bid, closed: false };
      }
      const keyUsed = await c.query(`SELECT 1 FROM contractor_job_bids WHERE company_id = $1 AND award_idempotency_key = $2 AND id <> $3`, [bid.company_id, key, bid.id]);
      if (keyUsed.rows.length) fail(409, "This Idempotency-Key was already used for a different award");

      const d = decideBidTransition(bid.status, "award");
      if (!d.ok) fail(d.status, d.message);
      const cap = decideFill(post);
      if (!cap.ok) fail(cap.status, cap.message);
      await requireGate(deps, post.company_id);

      const w = await c.query(`SELECT id, company_id, worker_type, worker_group, status FROM workers WHERE id = $1`, [bid.contractor_id]);
      const wr = w.rows[0];
      const bidder: WorkerIdentity | null = wr ? { workerId: wr.id, companyId: wr.company_id, workerType: wr.worker_type, workerGroup: wr.worker_group, status: wr.status } : null;
      if (!bidder || wr.worker_type !== "contractor" || (wr.status && wr.status !== "active")
          || !(await crossCompanyContractorAllowed(c, post, bidder))) {
        fail(409, "This contractor is no longer eligible for this posting");
      }

      // Existing proposal workflow — same numbering scheme as POST /api/contractor-proposals.
      const cnt = await c.query(`SELECT COUNT(*)::int AS c FROM contractor_proposals WHERE contractor_id = $1`, [bid.contractor_id]);
      const proposalNumber = `CP-${String(bid.contractor_id).slice(-4).toUpperCase()}-${String(Number(cnt.rows[0].c) + 1).padStart(4, "0")}`;
      const amount = awardProposalAmount(bid);
      const scheduleNotes = [
        bid.estimated_start_date ? `Estimated start: ${isoDateOf(bid.estimated_start_date)}` : null,
        bid.estimated_completion_date ? `Estimated completion: ${isoDateOf(bid.estimated_completion_date)}` : null,
        post.opportunity_type === "recurring_work" ? `Recurring (${post.recurrence_frequency ?? "custom"})${bid.recurrence_terms ? ": " + bid.recurrence_terms : ""}` : null,
        bid.proposed_schedule ? `Proposed schedule: ${bid.proposed_schedule}` : null,
        bid.availability ? `Availability: ${bid.availability}` : null,
      ].filter(Boolean).join("\n") || null;
      const prop = await c.query(
        `INSERT INTO contractor_proposals (
            company_id, contractor_id, proposal_number, title, description, scope_of_work, assumptions, exclusions,
            schedule_notes, issue_date, subtotal, amount, currency, payment_terms, job_id, estimated_hours,
            status, submitted_at, reviewed_at, reviewed_by_user_id, notes, job_post_id, job_bid_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11,$12,$13,$14,$15,'approved',$19,now(),$20,$16,$17,$18)
         RETURNING id, proposal_number`,
        [post.company_id, bid.contractor_id, proposalNumber, post.title, post.summary,
          bid.scope_and_deliverables || post.scope_of_work, bid.assumptions, bid.exclusions, scheduleNotes,
          isoDate(deps.now?.() ?? new Date()), amount, post.currency || "USD", post.payment_terms, post.cost_job_id,
          bid.estimated_hours, `Generated from job board award (posting ${post.id}, bid revision ${bid.revision_number}).`,
          post.id, bid.id, bid.submitted_at, actor.userId],
      );
      const proposalId = prop.rows[0].id as string;
      // Carry the agreed pricing model onto the proposal (migration 0049; absent → legacy amount-only proposal).
      if (await hasProposalPricingColumns(c)) {
        const pricing = proposalPricingFromBid(bid, post);
        await c.query(
          `UPDATE contractor_proposals SET pricing_type = $2, hourly_rate = $3, billing_frequency = $4 WHERE id = $1`,
          [proposalId, pricing.pricingType, pricing.hourlyRate, pricing.billingFrequency]);
      }
      await c.query(
        `INSERT INTO proposal_approval_events (proposal_id, event_type, old_status, new_status, actor_user_id, notes)
         VALUES ($1, 'created', NULL, 'approved', $2, $3)`,
        [proposalId, actor.userId, `Approved by awarding job-board bid revision ${bid.revision_number}`]);
      const { contract } = await ensureContractForProposal(c, proposalId, { actorUserId: actor.userId });
      await c.query(
        `INSERT INTO proposal_approval_events (proposal_id, event_type, old_status, new_status, actor_user_id, notes)
         VALUES ($1, 'contract_created', 'approved', 'approved', $2, $3)`,
        [proposalId, actor.userId, `Contract ${contract.contract_number}`]);

      const updBid = await c.query(
        `UPDATE contractor_job_bids SET status = 'converted_to_contract', converted_contract_id = $5, awarded_at = now(), awarded_by_user_id = $2,
            reviewed_at = now(), reviewed_by_user_id = $2, award_idempotency_key = $3, converted_proposal_id = $4, updated_at = now()
          WHERE id = $1 RETURNING *`,
        [bid.id, actor.userId, key, proposalId, contract.id]);
      const close = (cap as any).closeAfter as boolean;
      const updPost = await c.query(
        `UPDATE job_posts SET filled_count = filled_count + 1,
            status = CASE WHEN $2 THEN 'closed' ELSE status END,
            closed_at = CASE WHEN $2 THEN now() ELSE closed_at END,
            close_reason = CASE WHEN $2 THEN 'award_capacity_reached' ELSE close_reason END,
            updated_at = now()
          WHERE id = $1 RETURNING *`,
        [post.id, close]);

      await event(c, { post, bidId: bid.id, type: "bid_awarded", oldStatus: bid.status, newStatus: "awarded", actorUserId: actor.userId, details: { filledCount: updPost.rows[0].filled_count, workerClassification: post.worker_classification } });
      await event(c, { post, bidId: bid.id, type: "bid_converted_to_proposal", oldStatus: "awarded", newStatus: "converted_to_proposal", actorUserId: actor.userId, details: { proposalId, proposalNumber: prop.rows[0].proposal_number } });
      await event(c, { post, bidId: bid.id, type: "bid_converted_to_contract", oldStatus: "converted_to_proposal", newStatus: "converted_to_contract", actorUserId: actor.userId, details: { contractId: contract.id } });
      if (close) await event(c, { post, type: "post_closed", oldStatus: post.status, newStatus: "closed", actorUserId: actor.userId, details: { reason: "award_capacity_reached" } });
      return { replayed: false, post: updPost.rows[0], bid: updBid.rows[0], closed: close };
    });

    if (!out.replayed) {
      await notifyWorkers(deps.pool, [out.bid.contractor_id], {
        companyId: out.post.company_id, type: "job_bid_awarded", title: `You were awarded: ${out.post.title}`,
        body: "Your proposal is approved. The company is preparing your contract; you will be asked to sign it.", entityType: "contract",
        entityId: out.bid.converted_contract_id, actionUrl: `/app/contractor-hub?section=contracts&id=${out.bid.converted_contract_id}`,
      });
      if (out.closed) {
        const others = (await activeBidderIds(deps.pool, out.post.id)).filter((id) => id !== out.bid.contractor_id);
        await notifyWorkers(deps.pool, others, {
          companyId: out.post.company_id, type: "job_closed", title: `Job posting closed: ${out.post.title}`,
          body: "This posting is no longer accepting bids.", entityType: "job_post", entityId: out.post.id,
        });
      }
    }
    return {
      status: out.replayed ? 200 : 201,
      body: { replayed: out.replayed, bid: projectBidForAdmin(out.bid), proposalId: out.bid.converted_proposal_id, contractId: out.bid.converted_contract_id as string | null, post: projectPostForAdmin(out.post) },
    };
  });
}

// ── Invitations ─────────────────────────────────────────────────────────────
export function inviteContractors(deps: JobBoardDeps, actor: JobBoardActor, postId: string, contractorIds: unknown) {
  return run(async () => {
    if (!Array.isArray(contractorIds) || !contractorIds.length || contractorIds.length > 200) fail(400, "Provide 1–200 contractor ids");
    const ids = Array.from(new Set((contractorIds as unknown[]).map(String)));
    if (ids.some((i) => !UUID_RE.test(i))) fail(400, "Invalid contractor id");
    const out = await tx(deps.pool, async (c) => {
      const post = await loadPost(deps, c, postId, "FOR UPDATE");
      await requireManage(actor, post.company_id, NOT_FOUND_POST);
      requireContractorPost(post);
      if (!["draft", "published", "paused"].includes(post.status)) fail(409, `Cannot invite contractors to a ${post.status} posting`);
      await requireGate(deps, post.company_id);
      const w = await c.query(`SELECT id FROM workers WHERE id = ANY($1::varchar[]) AND company_id = $2 AND worker_type = 'contractor'`, [ids, post.company_id]);
      if (w.rows.length !== ids.length) fail(400, "Every invited contractor must be a contractor of this company");
      const invited: string[] = [];
      for (const id of ids) {
        const r = await c.query(
          `INSERT INTO contractor_job_invitations (tenant_id, company_id, job_post_id, contractor_id, invited_by_user_id)
           VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (job_post_id, contractor_id) DO UPDATE
             SET status = 'invited', invited_at = now(), invited_by_user_id = EXCLUDED.invited_by_user_id, revoked_at = NULL, revoked_by_user_id = NULL
             WHERE contractor_job_invitations.status = 'revoked'
           RETURNING id`,
          [post.tenant_id, post.company_id, post.id, id, actor.userId]);
        if (r.rows.length) {
          invited.push(id);
          await event(c, { post, type: "contractor_invited", actorUserId: actor.userId, details: { contractorId: id } });
        }
      }
      return { post, invited };
    });
    if (out.post.status === "published") {
      await notifyWorkers(deps.pool, out.invited, {
        companyId: out.post.company_id, type: "job_invited", title: `You're invited to bid: ${out.post.title}`,
        entityType: "job_post", entityId: out.post.id,
      });
    }
    return { status: 201, body: { invited: out.invited.length } };
  });
}

export function listInvitations(deps: JobBoardDeps, actor: JobBoardActor, postId: string) {
  return run(async () => {
    const post = await loadPost(deps, deps.pool, postId);
    await requireManage(actor, post.company_id, NOT_FOUND_POST);
    const r = await deps.pool.query(
      `SELECT i.id, i.contractor_id, i.status, i.invited_at, i.revoked_at,
              TRIM(COALESCE(w.first_name,'') || ' ' || COALESCE(w.last_name,'')) AS contractor_name
         FROM contractor_job_invitations i JOIN workers w ON w.id = i.contractor_id
        WHERE i.job_post_id = $1 AND i.company_id = $2 ORDER BY i.invited_at`, [post.id, post.company_id]);
    return { body: r.rows.map((i: any) => ({ id: i.id, contractorId: i.contractor_id, contractorName: i.contractor_name, status: i.status, invitedAt: i.invited_at, revokedAt: i.revoked_at })) };
  });
}

export function revokeInvitation(deps: JobBoardDeps, actor: JobBoardActor, invitationId: string) {
  return run(async () => {
    if (!UUID_RE.test(String(invitationId))) fail(404, "Invitation not found");
    return tx(deps.pool, async (c) => {
      const r = await c.query(`SELECT * FROM contractor_job_invitations WHERE id = $1 FOR UPDATE`, [invitationId]);
      const inv = r.rows[0];
      if (!inv) fail(404, "Invitation not found");
      await requireManage(actor, inv.company_id, "Invitation not found");
      const post = await loadPost(deps, c, inv.job_post_id);
      if (inv.status === "revoked") return { body: { id: inv.id, status: "revoked" } };
      await c.query(`UPDATE contractor_job_invitations SET status = 'revoked', revoked_at = now(), revoked_by_user_id = $2 WHERE id = $1`, [inv.id, actor.userId]);
      await event(c, { post, type: "contractor_invitation_revoked", actorUserId: actor.userId, details: { contractorId: inv.contractor_id } });
      return { body: { id: inv.id, status: "revoked" } };
    });
  });
}

// ── Questions ───────────────────────────────────────────────────────────────
export function askQuestion(deps: JobBoardDeps, actor: JobBoardActor, postId: string, question: unknown) {
  return run(async () => {
    const who = requireContractor(actor);
    const text = String(question ?? "").trim();
    if (!text || text.length > 4000) fail(400, "Enter a question (up to 4,000 characters)");
    const out = await tx(deps.pool, async (c) => {
      const post = await loadPost(deps, c, postId, "FOR SHARE");
      requireContractorPost(post);
      const vis = await workerCanSeePost(c, post, who, actor.userId);
      if (!vis.eligible && !vis.hasBid) fail(404, NOT_FOUND_POST);
      if (!["published", "paused"].includes(post.status)) fail(409, `Questions are closed for a ${post.status} posting`);
      await requireGate(deps, post.company_id);
      const ins = await c.query(
        `INSERT INTO contractor_job_questions (tenant_id, company_id, job_post_id, contractor_id, asked_by_user_id, question)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [post.tenant_id, post.company_id, post.id, who.workerId, actor.userId, text]);
      await event(c, { post, type: "question_asked", actorUserId: actor.userId, actorWorkerId: who.workerId, details: { questionId: ins.rows[0].id } });
      return { post, q: ins.rows[0] };
    });
    await notifyCompanyAdmins(deps.pool, {
      companyId: out.post.company_id, type: "job_question_asked", title: `New question on: ${out.post.title}`,
      entityType: "job_post", entityId: out.post.id,
    });
    return { status: 201, body: projectQuestion(out.q, true) };
  });
}

function projectQuestion(q: any, includeAsker: boolean) {
  return {
    id: q.id, question: q.question, answer: q.answer, answeredAt: q.answered_at, isPublic: q.is_public, createdAt: q.created_at,
    ...(includeAsker ? { contractorId: q.contractor_id, contractorName: q.contractor_name ?? undefined } : {}),
  };
}

export function listQuestions(deps: JobBoardDeps, actor: JobBoardActor, postId: string) {
  return run(async () => {
    const post = await loadPost(deps, deps.pool, postId);
    if (await canManage(actor, post.company_id)) {
      const r = await deps.pool.query(
        `SELECT q.*, TRIM(COALESCE(w.first_name,'') || ' ' || COALESCE(w.last_name,'')) AS contractor_name
           FROM contractor_job_questions q JOIN workers w ON w.id = q.contractor_id
          WHERE q.job_post_id = $1 AND q.company_id = $2 ORDER BY q.created_at`, [post.id, post.company_id]);
      return { body: r.rows.map((q: any) => projectQuestion(q, true)) };
    }
    const who = actor.worker;
    if (!who) fail(404, NOT_FOUND_POST);
    const vis = await workerCanSeePost(deps.pool, post, who!, actor.userId);
    if (!vis.eligible && !vis.hasBid) fail(404, NOT_FOUND_POST);
    const r = await deps.pool.query(
      `SELECT * FROM contractor_job_questions
        WHERE job_post_id = $1 AND company_id = $2 AND (contractor_id = $3 OR (is_public AND answer IS NOT NULL))
        ORDER BY created_at`, [post.id, post.company_id, who!.workerId]);
    // Public questions never reveal who asked; a contractor's own are marked as such.
    return { body: r.rows.map((q: any) => ({ ...projectQuestion(q, false), mine: q.contractor_id === who!.workerId })) };
  });
}

export function answerQuestion(deps: JobBoardDeps, actor: JobBoardActor, questionId: string, body: { answer?: unknown; isPublic?: unknown }) {
  return run(async () => {
    if (!UUID_RE.test(String(questionId))) fail(404, "Question not found");
    const answer = String(body?.answer ?? "").trim();
    if (!answer || answer.length > 8000) fail(400, "Enter an answer (up to 8,000 characters)");
    const isPublic = body?.isPublic === true;
    const out = await tx(deps.pool, async (c) => {
      const r = await c.query(`SELECT * FROM contractor_job_questions WHERE id = $1 FOR UPDATE`, [questionId]);
      const q = r.rows[0];
      if (!q) fail(404, "Question not found");
      await requireManage(actor, q.company_id, "Question not found");
      const post = await loadPost(deps, c, q.job_post_id);
      const upd = await c.query(
        `UPDATE contractor_job_questions SET answer = $2, is_public = $3, answered_by_user_id = $4, answered_at = now(), updated_at = now()
          WHERE id = $1 RETURNING *`, [q.id, answer, isPublic, actor.userId]);
      await event(c, { post, type: q.answer ? "question_answer_updated" : "question_answered", actorUserId: actor.userId, details: { questionId: q.id, isPublic } });
      return { post, q: upd.rows[0] };
    });
    await notifyWorkers(deps.pool, [out.q.contractor_id], {
      companyId: out.post.company_id, type: "job_question_answered", title: `Your question was answered: ${out.post.title}`,
      entityType: "job_post", entityId: out.post.id,
    });
    return { body: projectQuestion(out.q, true) };
  });
}

// ── Attachments (private store) ─────────────────────────────────────────────
export const JOB_ATTACHMENT_MAX_BYTES = 15 * 1024 * 1024;
export const JOB_ATTACHMENT_EXTENSIONS = /\.(pdf|png|jpe?g|webp|heic|tiff?|docx?|xlsx?|csv|txt)$/i;

export function privateStoreRoot(): string {
  return path.resolve(process.env.PRIVATE_STORAGE_DIR || path.join(process.cwd(), "storage", "private"));
}

function resolveStorageKey(key: string): string {
  const root = privateStoreRoot();
  const abs = path.resolve(root, key);
  if (!abs.startsWith(root + path.sep)) fail(404, "Attachment not found");
  return abs;
}

async function writePrivateFile(companyId: string, originalName: string, bytes: Buffer): Promise<string> {
  const ext = (path.extname(originalName).toLowerCase().match(/^\.[a-z0-9]{1,5}$/) || [""])[0];
  const key = path.posix.join("contractor-jobs", companyId.replace(/[^A-Za-z0-9-]/g, ""), crypto.randomUUID() + ext);
  const abs = resolveStorageKey(key);
  await fs.promises.mkdir(path.dirname(abs), { recursive: true, mode: 0o700 });
  await fs.promises.writeFile(abs, bytes, { mode: 0o600, flag: "wx" });
  return key;
}

export interface UploadedFile { originalname: string; mimetype?: string; size: number; buffer: Buffer }

function checkFile(file: UploadedFile | undefined) {
  if (!file || !file.buffer?.length) fail(400, "Attach a file");
  if (file!.size > JOB_ATTACHMENT_MAX_BYTES) fail(413, "File exceeds the 15 MB limit");
  if (!JOB_ATTACHMENT_EXTENSIONS.test(file!.originalname)) fail(400, "Unsupported file type");
}

function safeName(n: string) { return path.basename(n).replace(/[^\w.\- ()]/g, "_").slice(0, 200) || "attachment"; }

function projectAttachment(a: any) {
  return { id: a.id, fileName: a.file_name, contentType: a.content_type, fileSize: a.file_size, bidId: a.bid_id, createdAt: a.created_at };
}

export function addPostAttachment(deps: JobBoardDeps, actor: JobBoardActor, postId: string, file: UploadedFile | undefined) {
  return run(async () => {
    checkFile(file);
    const post = await loadPost(deps, deps.pool, postId);
    await requireManage(actor, post.company_id, NOT_FOUND_POST);
    if (!["draft", "published", "paused"].includes(post.status)) fail(409, `Cannot attach files to a ${post.status} posting`);
    await requireGate(deps, post.company_id);
    const key = await writePrivateFile(post.company_id, file!.originalname, file!.buffer);
    return tx(deps.pool, async (c) => {
      const ins = await c.query(
        `INSERT INTO job_post_attachments (tenant_id, company_id, job_post_id, bid_id, storage_key, file_name, content_type, file_size, uploaded_by_user_id)
         VALUES ($1,$2,$3,NULL,$4,$5,$6,$7,$8) RETURNING *`,
        [post.tenant_id, post.company_id, post.id, key, safeName(file!.originalname), file!.mimetype ?? null, file!.size, actor.userId]);
      await event(c, { post, type: "post_attachment_added", actorUserId: actor.userId, details: { attachmentId: ins.rows[0].id, fileName: ins.rows[0].file_name } });
      return { status: 201, body: projectAttachment(ins.rows[0]) };
    });
  });
}

export function addBidAttachment(deps: JobBoardDeps, actor: JobBoardActor, bidId: string, file: UploadedFile | undefined) {
  return run(async () => {
    const who = requireContractor(actor);
    checkFile(file);
    const bid = await loadBid(deps, deps.pool, bidId);
    await requireOwnBid(deps.pool, bid, who);
    if (!bidIsContractorEditable(bid.status)) fail(409, `Cannot attach files to a ${bid.status.replace(/_/g, " ")} bid`);
    const post = await loadPost(deps, deps.pool, bid.job_post_id);
    requireContractorPost(post);
    await requireGate(deps, post.company_id);
    const key = await writePrivateFile(bid.company_id, file!.originalname, file!.buffer);
    return tx(deps.pool, async (c) => {
      const ins = await c.query(
        `INSERT INTO job_post_attachments (tenant_id, company_id, job_post_id, bid_id, storage_key, file_name, content_type, file_size, uploaded_by_user_id, uploaded_by_worker_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [bid.tenant_id, bid.company_id, bid.job_post_id, bid.id, key, safeName(file!.originalname), file!.mimetype ?? null, file!.size, actor.userId, who.workerId]);
      await event(c, { post, bidId: bid.id, type: "bid_attachment_added", actorUserId: actor.userId, actorWorkerId: who.workerId, details: { attachmentId: ins.rows[0].id } });
      return { status: 201, body: projectAttachment(ins.rows[0]) };
    });
  });
}

export function listBidAttachments(deps: JobBoardDeps, actor: JobBoardActor, bidId: string) {
  return run(async () => {
    const bid = await loadBid(deps, deps.pool, bidId);
    if (!((await canManage(actor, bid.company_id)) && bidVisibleToAdmin(bid))) {
      if (!actor.worker) fail(404, NOT_FOUND_BID);
      await requireOwnBid(deps.pool, bid, actor.worker!);
    }
    const r = await deps.pool.query(`SELECT * FROM job_post_attachments WHERE bid_id = $1 AND company_id = $2 AND removed_at IS NULL ORDER BY created_at`, [bid.id, bid.company_id]);
    return { body: r.rows.map(projectAttachment) };
  });
}

/** `p` is exactly as the award left it: both timestamps are the insert's, and only 'created' was logged. */
const UNTOUCHED_AWARD_DRAFT = `p.status = 'draft' AND p.updated_at = p.created_at AND p.deleted_at IS NULL AND p.is_archived IS NOT TRUE
  AND NOT EXISTS (SELECT 1 FROM proposal_approval_events e WHERE e.proposal_id = p.id AND e.event_type <> 'created')`;

/** Authorize an attachment download; returns the absolute path + headers. Never via /uploads. */
export function authorizeAttachmentDownload(deps: JobBoardDeps, actor: JobBoardActor, attachmentId: string) {
  return run(async () => {
    if (!UUID_RE.test(String(attachmentId))) fail(404, "Attachment not found");
    const r = await deps.pool.query(`SELECT * FROM job_post_attachments WHERE id = $1 AND removed_at IS NULL`, [attachmentId]);
    const a = r.rows[0];
    if (!a) fail(404, "Attachment not found");
    await assertTenantConsistent(deps, a);
    const admin = await canManage(actor, a.company_id);
    if (a.bid_id) {
      const bid = await loadBid(deps, deps.pool, a.bid_id);
      if (!(admin && bidVisibleToAdmin(bid))) {
        if (!actor.worker) fail(404, "Attachment not found");
        try { await requireOwnBid(deps.pool, bid, actor.worker!); } catch { fail(404, "Attachment not found"); }
      }
    } else if (!admin) {
      const post = await loadPost(deps, deps.pool, a.job_post_id);
      if (!actor.worker && actor.applicant) {
        if (!(await applicantCanSeePost(deps.pool, post, actor.applicant))) fail(404, "Attachment not found");
        const abs0 = resolveStorageKey(a.storage_key);
        if (!fs.existsSync(abs0)) fail(404, "Attachment not found");
        return { body: { absPath: abs0, fileName: a.file_name as string, contentType: (a.content_type as string) || "application/octet-stream" } };
      }
      if (!actor.worker) fail(404, "Attachment not found");
      const vis = await workerCanSeePost(deps.pool, post, actor.worker!, actor.userId);
      if (!vis.eligible && !vis.hasBid) fail(404, "Attachment not found");
    }
    const abs = resolveStorageKey(a.storage_key);
    if (!fs.existsSync(abs)) fail(404, "Attachment not found");
    return { body: { absPath: abs, fileName: a.file_name as string, contentType: (a.content_type as string) || "application/octet-stream" } };
  });
}

export function removeAttachment(deps: JobBoardDeps, actor: JobBoardActor, attachmentId: string) {
  return run(async () => {
    if (!UUID_RE.test(String(attachmentId))) fail(404, "Attachment not found");
    return tx(deps.pool, async (c) => {
      const r = await c.query(`SELECT * FROM job_post_attachments WHERE id = $1 AND removed_at IS NULL FOR UPDATE`, [attachmentId]);
      const a = r.rows[0];
      if (!a) fail(404, "Attachment not found");
      const post = await loadPost(deps, c, a.job_post_id);
      if (a.bid_id) {
        const bid = await loadBid(deps, c, a.bid_id);
        if (!actor.worker) fail(404, "Attachment not found");
        await requireOwnBid(c, bid, actor.worker!);
        if (!bidIsContractorEditable(bid.status)) fail(409, "This bid can no longer be changed");
      } else {
        await requireManage(actor, a.company_id, "Attachment not found");
      }
      // Soft removal only — the file and row are retained for audit.
      await c.query(`UPDATE job_post_attachments SET removed_at = now(), removed_by_user_id = $2 WHERE id = $1`, [a.id, actor.userId]);
      await event(c, { post, bidId: a.bid_id, type: "attachment_removed", actorUserId: actor.userId, actorWorkerId: actor.worker?.workerId ?? null, details: { attachmentId: a.id } });
      return { body: { id: a.id, removed: true } };
    });
  });
}

// ── Dashboard summaries ─────────────────────────────────────────────────────
export function adminSummary(deps: JobBoardDeps, actor: JobBoardActor, companyId: string) {
  return run(async () => {
    await requireManage(actor, companyId, "Company not found");
    const r = await deps.pool.query(
      `SELECT
         (SELECT count(*)::int FROM job_posts WHERE company_id = $1 AND status = 'published') AS published,
         (SELECT count(*)::int FROM contractor_job_bids WHERE company_id = $1 AND status IN ('submitted','under_review')) AS awaiting_review,
         (SELECT count(*)::int FROM employment_applications WHERE company_id = $1 AND status IN ('submitted','under_review')) AS applications_awaiting_review,
         (SELECT count(*)::int FROM employment_applications WHERE company_id = $1 AND hired_at >= date_trunc('month', now())) AS hires_this_month,
         (SELECT count(*)::int FROM job_posts WHERE company_id = $1 AND status = 'published'
             AND application_deadline BETWEEN now() AND now() + interval '3 days') AS closing_soon,
         (SELECT count(*)::int FROM contractor_job_bids WHERE company_id = $1 AND awarded_at >= date_trunc('month', now())) AS awards_this_month`,
      [companyId]);
    const s = r.rows[0];
    return { body: {
      publishedJobs: s.published, proposalsAwaitingReview: s.awaiting_review, applicationsAwaitingReview: s.applications_awaiting_review,
      closingSoon: s.closing_soon, awardsThisMonth: s.awards_this_month, hiresThisMonth: s.hires_this_month,
    } };
  });
}

export function workerSummary(deps: JobBoardDeps, actor: JobBoardActor) {
  return run(async () => {
    if (!actor.worker && actor.applicant) {
      const rows = await listApplicantPosts(deps, actor, actor.applicant, {});
      const a = await deps.pool.query(
        `SELECT count(*) FILTER (WHERE status IN ('draft','submitted','under_review','interviewing','offer_extended'))::int AS active
           FROM employment_applications WHERE applicant_user_id = $1 AND company_id = $2`, [actor.userId, actor.applicant.companyId]);
      return { body: { availableJobs: rows.filter((p) => p.acceptingSubmissions && !p.myApplicationId).length,
        activeProposals: 0, revisionRequested: 0, awardedProposals: 0, activeApplications: a.rows[0].active } };
    }
    const who = requireWorker(actor);
    const available = await listAvailablePosts(deps, actor);
    const r = await deps.pool.query(
      `SELECT count(*) FILTER (WHERE status IN ('draft','submitted','under_review','shortlisted','revision_requested'))::int AS active,
              count(*) FILTER (WHERE status = 'revision_requested')::int AS revision_requested,
              count(*) FILTER (WHERE status IN ('awarded','converted_to_proposal','converted_to_contract'))::int AS awarded
         FROM contractor_job_bids b ${MY_BID_SCOPE}`, [who.workerId, who.companyId]);
    const a = await deps.pool.query(
      `SELECT count(*) FILTER (WHERE status IN ('draft','submitted','under_review','interviewing','offer_extended'))::int AS active
         FROM employment_applications WHERE applicant_user_id = $1 AND company_id = $2`, [actor.userId, who.companyId]);
    const rows = available.ok ? (available.body as any[]) : [];
    return { body: {
      availableJobs: rows.filter((p) => p.acceptingSubmissions && !p.myBidId && !p.myApplicationId).length,
      activeProposals: r.rows[0].active, revisionRequested: r.rows[0].revision_requested, awardedProposals: r.rows[0].awarded,
      activeApplications: a.rows[0].active,
    } };
  });
}

// ── Background maintenance (idempotent; every row keeps its own tenant/company) ──
export async function runJobBoardMaintenance(pool: Pool, now: Date = new Date()): Promise<{ expired: number; contractsLinked: number; awardsRecovered: number; deadlineReminders: number }> {
  if (!(await jobBoardSchemaReady(pool))) return { expired: 0, contractsLinked: 0, awardsRecovered: 0, deadlineReminders: 0 };
  const today = isoDate(now);
  let expired = 0, awardsRecovered = 0, contractsLinked = 0, deadlineReminders = 0;

  // 1. Fixed-term recurring postings whose end date has passed → closed.
  const toClose = await pool.query(
    `SELECT id FROM job_posts WHERE status IN ('published','paused') AND opportunity_type = 'recurring_work'
        AND end_date IS NOT NULL AND end_date < $1::date LIMIT 500`, [today]);
  for (const { id } of toClose.rows) {
    const closed = await tx(pool, async (c) => {
      const r = await c.query(`SELECT * FROM job_posts WHERE id = $1 FOR UPDATE SKIP LOCKED`, [id]);
      const post = r.rows[0];
      if (!post || post.status === "closed" || post.status === "archived") return null; // raced / already handled
      await c.query(`UPDATE job_posts SET status = 'closed', closed_at = now(), close_reason = 'end_date_passed', updated_at = now() WHERE id = $1`, [post.id]);
      await event(c, { post, type: "post_closed", oldStatus: post.status, newStatus: "closed", details: { reason: "end_date_passed", automatic: true } });
      return post;
    });
    if (closed) {
      expired++;
      await notifyWorkers(pool, await activeCandidateWorkerIds(pool, closed), {
        companyId: closed.company_id, type: "job_closed", title: `Job posting closed: ${closed.title}`,
        body: "This posting reached its end date.", entityType: "job_post", entityId: closed.id,
      });
    }
  }

  // 2a. Awards made before an award approved the proposal: the administrator accepted the terms, but the
  // proposal was left as an untouched draft with the contractor. Finish that approval from the same
  // record. A proposal anyone has edited, sent or archived since is left for a person.
  const stranded = await pool.query(
    `SELECT b.id AS bid_id, p.id AS proposal_id FROM contractor_job_bids b
       JOIN contractor_proposals p ON p.id = b.converted_proposal_id AND p.job_bid_id = b.id AND p.company_id = b.company_id AND p.contractor_id = b.contractor_id
       JOIN workers w ON w.id = p.contractor_id AND w.status = 'active'
      WHERE b.status = 'converted_to_proposal' AND b.awarded_by_user_id IS NOT NULL AND ${UNTOUCHED_AWARD_DRAFT} LIMIT 100`);
  for (const row of stranded.rows) {
    const done = await tx(pool, async (c) => {
      const bid = (await c.query(`SELECT * FROM contractor_job_bids WHERE id = $1 AND status = 'converted_to_proposal' FOR UPDATE SKIP LOCKED`, [row.bid_id])).rows[0];
      if (!bid) return null;
      const p = (await c.query(
        `UPDATE contractor_proposals p SET status = 'approved', submitted_at = $2, reviewed_at = $3, reviewed_by_user_id = $4, updated_at = now()
          WHERE p.id = $1 AND ${UNTOUCHED_AWARD_DRAFT} RETURNING p.*`, [row.proposal_id, bid.submitted_at, bid.awarded_at, bid.awarded_by_user_id])).rows[0];
      if (!p) return null;
      const { contract } = await ensureContractForProposal(c, p.id, { actorUserId: bid.awarded_by_user_id, numberPrefix: "CON-RPR" });
      await c.query(
        `INSERT INTO proposal_approval_events (proposal_id, event_type, old_status, new_status, actor_user_id, notes) VALUES ($1, 'contract_repaired', 'draft', 'approved', $2, $3)`,
        [p.id, bid.awarded_by_user_id, `Completed the approval made when the proposal was accepted on the job board; created contract ${contract.contract_number}`]);
      return { p, contract };
    }).catch((e) => { console.error(`[job-board] award recovery failed for bid ${row.bid_id}:`, (e as Error)?.message); return null; });
    if (!done) continue;
    awardsRecovered++;
    await notifyCompanyAdmins(pool, {
      companyId: done.p.company_id, type: "proposal_converted_contract", title: `Contract ready: ${done.contract.title}`,
      body: "An approved proposal now has its contract. Send it for signature.", entityType: "contract", entityId: done.contract.id,
      actionUrl: `/app/contractor-hub?section=contracts&id=${done.contract.id}`,
    });
  }

  // 2b. Proposals that became contracts → bid converted_to_contract (once).
  const linked = await pool.query(
    `SELECT DISTINCT ON (b.id) b.id AS bid_id, cc.id AS contract_id
       FROM contractor_job_bids b
       JOIN contractor_contracts cc ON cc.proposal_id = b.converted_proposal_id AND cc.company_id = b.company_id
      WHERE b.status = 'converted_to_proposal'
      ORDER BY b.id, cc.created_at LIMIT 500`);
  for (const row of linked.rows) {
    const ok = await tx(pool, async (c) => {
      const r = await c.query(`SELECT * FROM contractor_job_bids WHERE id = $1 FOR UPDATE SKIP LOCKED`, [row.bid_id]);
      const bid = r.rows[0];
      if (!bid || bid.status !== "converted_to_proposal") return false;
      await c.query(`UPDATE contractor_job_bids SET status = 'converted_to_contract', converted_contract_id = $2, updated_at = now() WHERE id = $1`, [bid.id, row.contract_id]);
      await event(c, { post: { id: bid.job_post_id, company_id: bid.company_id, tenant_id: bid.tenant_id }, bidId: bid.id, type: "bid_converted_to_contract", oldStatus: bid.status, newStatus: "converted_to_contract", details: { contractId: row.contract_id, automatic: true } });
      return true;
    });
    if (ok) contractsLinked++;
  }

  // 3. Deadline within 24h → remind contractors with an unsubmitted bid (once per bid).
  const due = await pool.query(
    `SELECT b.id AS bid_id, b.contractor_id, b.tenant_id, b.company_id, p.id AS post_id, p.title
       FROM contractor_job_bids b JOIN job_posts p ON p.id = b.job_post_id AND p.company_id = b.company_id
      WHERE p.status = 'published' AND p.application_deadline BETWEEN $1::timestamp AND $1::timestamp + interval '24 hours'
        AND b.status IN ('draft','revision_requested')
        AND NOT EXISTS (SELECT 1 FROM contractor_job_bid_events e WHERE e.bid_id = b.id AND e.event_type = 'deadline_reminder_sent')
      LIMIT 500`, [now.toISOString()]);
  for (const row of due.rows) {
    await event(pool, { post: { id: row.post_id, company_id: row.company_id, tenant_id: row.tenant_id }, bidId: row.bid_id, type: "deadline_reminder_sent", details: { automatic: true } });
    await notifyWorkers(pool, [row.contractor_id], {
      companyId: row.company_id, type: "job_deadline_approaching", title: `Bid deadline approaching: ${row.title}`,
      body: "Submit your bid before the deadline.", entityType: "job_bid", entityId: row.bid_id,
    });
    deadlineReminders++;
  }
  return { expired, contractsLinked, awardsRecovered, deadlineReminders };
}
