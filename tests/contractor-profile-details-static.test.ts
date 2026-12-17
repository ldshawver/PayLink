/**
 * Static guards for the contractor "Your details" questionnaire and the
 * W-9 + ID onboarding layout. No database.
 *   npx tsx tests/contractor-profile-details-static.test.ts
 */
import fs from "node:fs";
import { normalizeProfileDetails } from "../server/contractor-onboarding/profile-details";

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.error(`  ✗ ${name}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ""}`); }
};
const svc = fs.readFileSync("server/contractor-onboarding/profile-details.ts", "utf8");
const routes = fs.readFileSync("server/routes.ts", "utf8");
const page = fs.readFileSync("client/src/pages/my-onboarding.tsx", "utf8");
const adi = fs.readFileSync("server/contractor-onboarding/adi.ts", "utf8");

const ok = normalizeProfileDetails({ address: " 1  Main St ", city: "Fresno", state: "ca", zip: "93701", phone: "559-555-0100", ssn: "123-45-6789" });
check("normalizer: trims, upper-cases state, formats US phone, drops unknown keys",
  ok.ok && JSON.stringify(ok.value) === JSON.stringify({ address: "1 Main St", address2: null, city: "Fresno", state: "CA", zip: "93701", phone: "(559) 555-0100" }), ok);
check("normalizer: required fields enforced", !normalizeProfileDetails({ address: "1 Main", city: "", state: "CA", zip: "93701", phone: "5595550100" }).ok);
check("normalizer: bad ZIP / state / phone refused",
  !normalizeProfileDetails({ address: "1", city: "F", state: "C", zip: "93701", phone: "5595550100" }).ok
  && !normalizeProfileDetails({ address: "1", city: "F", state: "CA", zip: "937", phone: "5595550100" }).ok
  && !normalizeProfileDetails({ address: "1", city: "F", state: "CA", zip: "93701", phone: "12" }).ok);
check("service: no tax ID, DOB, bank or ID-number fields", !/\b(ssn|tin|ein|tax_?id|date_of_birth|dob|routing|account_number|license_number)\b/i.test(svc));
check("service: only drizzle-orm and ../db imports (no network/AI)", (svc.match(/^import .* from "([^"]+)";$/gm) ?? []).every((l) => /from "(drizzle-orm|\.\.\/db)"/.test(l)));
check("service: every worker query is scoped by id AND company_id", (svc.match(/FROM workers WHERE id = \$\{workerId\} AND company_id = \$\{companyId\}/g) ?? []).length === 2
  && /UPDATE workers SET[\s\S]*WHERE id = \$\{workerId\} AND company_id = \$\{companyId\}/.test(svc));
check("service: audit stores changed field names only", /'profile_details_saved', \$\{JSON\.stringify\(\{ fields: changed \}\)\}/.test(svc));
check("routes: GET + PUT own profile details, auth + CSRF, own contractor only",
  /app\.get\("\/api\/my-onboarding\/profile-details", requireAuth,[\s\S]{0,120}ownContractor\(req\)/.test(routes)
  && /app\.put\("\/api\/my-onboarding\/profile-details", requireAuth, requireCsrfToken,[\s\S]{0,120}ownContractor\(req\)/.test(routes));
check("routes: saving details can trigger the staff ready notification", /saveProfileDetails\([\s\S]{0,300}notifyStaffWhenReadySafe\(summary\?\.onboardingId\)/.test(routes));
check("page: W-9 and ID upload are one card", /data-testid="card-w9-and-id"[\s\S]{0,1200}kind="w9"[\s\S]{0,400}IdUpload side="front"/.test(page));
check("page: Your details card only for onboardings that have the step", /step\("profile_details"\) && <ProfileDetailsCard/.test(page) && page.includes('data-testid="button-save-profile-details"'));
check("ADI: questionnaire blocks only when the step exists; a missing number does not block",
  /steps\.has\("profile_details"\) && !done\("profile_details"\)/.test(adi) && /add\("number_on_approval", "info"/.test(adi) && !/missing_employee_number", "blocking"/.test(adi));

console.log(`\ncontractor profile details static: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
