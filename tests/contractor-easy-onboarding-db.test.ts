/**
 * Contractor easy onboarding — organization-wide numbers, contractor type,
 * number + PIN on approval, staff "ready" notification. DISPOSABLE database
 * only; no server, no email, no external calls.
 *
 *   TEST_DATABASE_URL=<disposable db with 0041–0045> npx tsx tests/contractor-easy-onboarding-db.test.ts
 */
import { Pool } from "pg";
import crypto from "node:crypto";

const FORBIDDEN = [/staging/i, /production/i, /^prod$/i, /apppaylinkstaging/i, /apppaylinkmain/i, /paylinkapp/i];
let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { passed++; console.log(`  ✓  ${name}`); }
  else { failed++; console.error(`  ✗  ${name}${detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 400)}` : ""}`); }
}

async function main() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) { console.log("TEST_DATABASE_URL not set — skipping easy onboarding DB tests (0 run)."); return; }
  for (const p of FORBIDDEN) if (p.test(url)) throw new Error("TEST_DATABASE_URL looks like staging/production. Refusing.");
  if (process.env.DATABASE_URL && process.env.DATABASE_URL === url) throw new Error("TEST_DATABASE_URL equals DATABASE_URL. Refusing.");
  const pool = new Pool({ connectionString: url, max: 4 });
  const dbName = (await pool.query("SELECT current_database() n")).rows[0].n as string;
  if (FORBIDDEN.some((p) => p.test(dbName))) throw new Error("protected database name");
  process.env.DATABASE_URL = url;
  const { db } = await import("../server/db");
  const { allocateEmployeeNumber } = await import("../server/employee-numbers");
  const { createContractorForOnboarding } = await import("../server/contractor-onboarding/create");
  const { notifyStaffWhenReady, issueNumberAndPin, READY_NOTIFICATION_TYPE } = await import("../server/contractor-onboarding/completion");
  const { normalizeProfileDetails, getProfileDetails, saveProfileDetails } = await import("../server/contractor-onboarding/profile-details");
  const { assessOnboarding } = await import("../server/contractor-onboarding/adi");

  const sfx = crypto.randomBytes(3).toString("hex");
  const companyIds: string[] = [], tenantIds: string[] = [], userIds: string[] = [];
  const mkTenant = async () => { const id = (await pool.query(`INSERT INTO tenants (name, slug, status) VALUES ($1,$1,'active') RETURNING id`, [`zz-easy-${sfx}-${tenantIds.length}`])).rows[0].id; tenantIds.push(id); return id as string; };
  const mkCompany = async (tenant: string | null) => {
    const c = crypto.randomUUID(); companyIds.push(c);
    await pool.query(`INSERT INTO companies (id, name, subscription_status) VALUES ($1,$2,'active')`, [c, `ZZ EASY ${sfx} ${companyIds.length}`]);
    if (tenant) await pool.query(`INSERT INTO tenant_companies (tenant_id, company_id, is_primary) VALUES ($1,$2,false)`, [tenant, c]);
    return c;
  };
  const mkUser = async (company: string) => {
    const u = crypto.randomUUID(); userIds.push(u);
    await pool.query(`INSERT INTO users (id, username, password, role, company_id, is_active) VALUES ($1,$2,'x','admin',$3,true)`, [u, `zz_easy_${sfx}_${userIds.length}`, company]);
    return u;
  };
  const yy = String(new Date().getUTCFullYear() % 100).padStart(2, "0");
  const alloc = (company: string) => db.transaction((tx) => allocateEmployeeNumber(tx as any, company));
  const addWorker = (company: string, num: string, type = "employee") => pool.query(
    `INSERT INTO workers (company_id, first_name, last_name, worker_type, status, is_active, employee_number) VALUES ($1,'Zz','Easy',$2,'active',true,$3)`, [company, type, num]);

  try {
    // ── organization-wide numbering ──────────────────────────────────────────
    const T = await mkTenant();
    const A = await mkCompany(T), B = await mkCompany(T);
    const solo = await mkCompany(null);
    await addWorker(A, `${yy}05`);
    const b1 = await alloc(B);
    check("first number in company B follows company A's highest (same organization)", b1 === `${yy}06`, b1);
    await addWorker(B, b1, "contractor");
    const a1 = await alloc(A);
    check("next number in company A continues the shared sequence", a1 === `${yy}07`, a1);
    await addWorker(A, a1);
    check("a company with no tenant keeps its own sequence", (await alloc(solo)) === `${yy}01`);
    const conc = await Promise.all([alloc(A), alloc(B), alloc(A), alloc(B)]);
    check("concurrent allocations across the organization never duplicate", new Set(conc).size === 4, conc);

    // ── contractor type + deferred number ───────────────────────────────────
    const admin = await mkUser(A);
    const mk = (email: string, kind?: "hourly" | "invoice") => createContractorForOnboarding({
      companyId: A, actorUserId: admin, flow: "full", deferNumber: true, contractorKind: kind,
      input: { firstName: "Hana", lastName: "Hourly", email, phone: "(555) 555-0100" } });
    const h = await mk(`hana-${sfx}@example.test`, "hourly");
    const i = await mk(`ivan-${sfx}@example.test`);
    if (!h.ok || !i.ok) throw new Error("create failed");
    const wh = (await pool.query(`SELECT contractor_type, worker_group, employee_number, pin, is_active FROM workers WHERE id=$1`, [h.workerId])).rows[0];
    const wi = (await pool.query(`SELECT contractor_type, worker_group FROM workers WHERE id=$1`, [i.workerId])).rows[0];
    check("hourly contractor stored as hourly / hourly_contractor", wh.contractor_type === "hourly" && wh.worker_group === "hourly_contractor", wh);
    check("default type is invoice / invoiced_contractor", wi.contractor_type === "invoice" && wi.worker_group === "invoiced_contractor", wi);
    check("no number, no PIN and inactive until approval", wh.employee_number === null && wh.pin === null && wh.is_active === false && h.employeeNumber === null);

    // ── "Your details" questionnaire ────────────────────────────────────────
    const steps = (await pool.query(`SELECT step_key, sequence FROM onboarding_steps WHERE onboarding_id=$1 ORDER BY sequence`, [h.onboardingId])).rows.map((r: any) => r.step_key);
    check("new onboardings include the Your details step before admin review", steps.indexOf("profile_details") > -1 && steps.indexOf("profile_details") < steps.indexOf("admin_review"), steps);
    const pre = await getProfileDetails(A, h.workerId);
    check("prefill shows the phone already on file and lists the missing address fields", pre?.details.phone === "(555) 555-0100"
      && ["address", "city", "state", "zip"].every((k) => pre!.missing.includes(k)) && !pre!.missing.includes("phone"), pre);
    check("questionnaire validation: state must be 2 letters, ZIP 5 digits",
      !normalizeProfileDetails({ address: "1 Main", city: "LA", state: "Cal", zip: "90001", phone: "5555550100" }).ok
      && !normalizeProfileDetails({ address: "1 Main", city: "LA", state: "CA", zip: "9001", phone: "5555550100" }).ok);
    const pd = normalizeProfileDetails({ address: " 1 Main St ", city: "Los Angeles", state: "ca", zip: "90001", phone: "555-555-0100" });
    if (!pd.ok) throw new Error("normalize failed");
    const saved = await saveProfileDetails({ companyId: A, workerId: h.workerId, onboardingId: h.onboardingId, actorUserId: admin, value: pd.value });
    const wpd = (await pool.query(`SELECT address, city, state, zip, phone FROM workers WHERE id=$1`, [h.workerId])).rows[0];
    check("saving writes the address to the worker record (state upper-cased)", wpd.address === "1 Main St" && wpd.state === "CA" && wpd.zip === "90001" && saved.changed.includes("address"), wpd);
    const pdStep = (await pool.query(`SELECT status FROM onboarding_steps WHERE onboarding_id=$1 AND step_key='profile_details'`, [h.onboardingId])).rows[0];
    check("…and completes the Your details step", pdStep.status === "completed", pdStep);
    const pdAudit = (await pool.query(`SELECT after_json FROM onboarding_audit_log WHERE onboarding_id=$1 AND event_type='profile_details_saved'`, [h.onboardingId])).rows;
    check("audit names the changed fields, never the values", pdAudit.length === 1 && !JSON.stringify(pdAudit[0].after_json).includes("Main"), pdAudit);
    const other = await saveProfileDetails({ companyId: B, workerId: h.workerId, onboardingId: null, actorUserId: admin, value: pd.value }).then(() => "saved", () => "refused");
    check("another company's id cannot write this worker", other === "refused");

    // ── ready notification ───────────────────────────────────────────────────
    check("not ready while steps are open → no notification", (await notifyStaffWhenReady(h.onboardingId)) === "not_ready");
    await pool.query(`UPDATE onboarding_steps SET status = CASE WHEN step_key='government_id' THEN 'submitted' ELSE 'completed' END
                       WHERE onboarding_id=$1 AND assigned_to_role='worker'`, [h.onboardingId]);
    check("all contractor steps done → creator notified", (await notifyStaffWhenReady(h.onboardingId)) === "notified");
    check("second call does not notify again", (await notifyStaffWhenReady(h.onboardingId)) === "already_notified");
    const notes = (await pool.query(`SELECT user_id, company_id, type, message, action_url FROM notifications WHERE company_id=$1 AND type=$2`, [A, READY_NOTIFICATION_TYPE])).rows;
    check("exactly one in-app notification, to the staff member who started it, in that company", notes.length === 1 && notes[0].user_id === admin, notes);
    check("notification has no email or phone", !/@|555/.test(String(notes[0]?.message)), notes[0]?.message);

    const asm = await assessOnboarding(db, A, h.onboardingId);
    check("ADI: a missing number does not block approval (it is issued on approval)",
      !!asm && !asm.findings.some((f) => f.severity === "blocking" && /number/.test(f.code)) && asm.findings.some((f) => f.code === "number_on_approval"), asm?.findings.map((f) => f.code));

    // ── number + PIN on approval ────────────────────────────────────────────
    const issued = await db.transaction((tx) => issueNumberAndPin(tx as any, A, h.workerId));
    const after = (await pool.query(`SELECT employee_number, pin, is_active, status::text AS status FROM workers WHERE id=$1`, [h.workerId])).rows[0];
    check("approval issues the next organization number, a 4-digit PIN, and activates", after.employee_number === issued.employeeNumber
      && new RegExp(`^${yy}\\d{2}$`).test(after.employee_number) && /^\d{4}$/.test(after.pin) && after.is_active === true && after.status === "active" && issued.pinIssued, { ...after, pin: !!after.pin });
    const again = await db.transaction((tx) => issueNumberAndPin(tx as any, A, h.workerId));
    const after2 = (await pool.query(`SELECT employee_number, pin FROM workers WHERE id=$1`, [h.workerId])).rows[0];
    check("issuing again keeps the same number and PIN", again.employeeNumber === after.employee_number && after2.pin === after.pin && !again.pinIssued);
    const all = (await pool.query(`SELECT employee_number, count(*)::int n FROM workers WHERE company_id = ANY($1) AND employee_number IS NOT NULL GROUP BY 1 HAVING count(*) > 1`, [[A, B]])).rows;
    check("no duplicate numbers anywhere in the organization", all.length === 0, all);
  } finally {
    await pool.query(`DELETE FROM notifications WHERE company_id = ANY($1)`, [companyIds]);
    for (const t of ["onboarding_audit_log", "onboarding_steps", "worker_onboarding"]) await pool.query(`DELETE FROM ${t} WHERE company_id = ANY($1)`, [companyIds]);
    await pool.query(`DELETE FROM workers WHERE company_id = ANY($1)`, [companyIds]);
    await pool.query(`DELETE FROM employee_number_counters WHERE company_id = ANY($1)`, [companyIds]).catch(() => {});
    await pool.query(`DELETE FROM users WHERE id = ANY($1)`, [userIds]);
    await pool.query(`DELETE FROM tenant_companies WHERE company_id = ANY($1)`, [companyIds]);
    await pool.query(`DELETE FROM companies WHERE id = ANY($1)`, [companyIds]);
    await pool.query(`DELETE FROM tenants WHERE id = ANY($1)`, [tenantIds]);
    await pool.end();
  }
  console.log(`\ncontractor easy onboarding DB: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
