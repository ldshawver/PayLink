/**
 * Contractor onboarding — "Full (new relationship + docs)": pure logic and
 * security shape. No database, no network.
 *
 *   npx tsx tests/contractor-full-onboarding-static.test.ts
 */
import fs from "node:fs";
import path from "node:path";
import { buildPrefillFields, isTaxIdLabel, keyOfLabel, prefillValues, CAPTURE_KEYS, PREFILL_KEYS, companyAddressLine } from "../server/contractor-onboarding/field-labels";
import { decideCaptures, normalizeCaptured } from "../server/contractor-onboarding/capture";
import { normalizePhone } from "../server/contractor-onboarding/create";
import { normalizeFullInput } from "../server/contractor-onboarding/full";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { passed++; console.log(`  ✓  ${name}`); }
  else { failed++; console.error(`  ✗  ${name}${detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 300)}` : ""}`); }
}
const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), "utf8");

// ── labels ───────────────────────────────────────────────────────────────────
for (const l of ["paylink.tin", "paylink.ssn", "paylink.ein", "TIN", "Taxpayer ID", "paylink.tax_id", "social security number", "Employer Identification Number"])
  check(`tax-id label refused: ${l}`, isTaxIdLabel(l) && keyOfLabel(l, CAPTURE_KEYS) === null && keyOfLabel(l, PREFILL_KEYS) === null);
for (const l of ["paylink.state", "paylink.tax_classification", "paylink.business_name", "paylink.requester", "paylink.contractor_name"])
  check(`ordinary label not mistaken for a tax id: ${l}`, !isTaxIdLabel(l));
check("label match is exact paylink.<key>", keyOfLabel("paylink.city", CAPTURE_KEYS) === "city" && keyOfLabel("city", CAPTURE_KEYS) === null
  && keyOfLabel("paylink.city.extra", CAPTURE_KEYS) === null && keyOfLabel("paylink.unknown", CAPTURE_KEYS) === null);

// ── prefill ──────────────────────────────────────────────────────────────────
const company = { name: "Adiken", legalName: "Adiken Properties LLC", address: "1 Main St", city: "Springfield", state: "IL", zip: "62701" };
const worker = { firstName: "Ana", lastName: "Lopez", email: "ana@example.test", phone: "(555) 555-0100", employeeNumber: "2601" };
const v = prefillValues(company, worker);
check("W-9 requester = legal name + street, city, state ZIP", v.requester === "Adiken Properties LLC\n1 Main St, Springfield, IL 62701", v.requester);
check("company name prefers the legal name", v.company_name === "Adiken Properties LLC");
check("address line tolerates missing parts", companyAddressLine({ ...company, address: null, zip: null }) === "Springfield, IL");
const vx = prefillValues({ ...company, email: "info@adiken.test" }, worker, { repName: "Luke Rep", repEmail: "rep@adiken.test", now: new Date("2026-12-04T06:30:00Z") });
check("agreement extras: company email, rep name/email, effective date in Pacific time",
  vx.company_email === "info@adiken.test" && vx.company_rep_name === "Luke Rep" && vx.company_rep_email === "rep@adiken.test" && vx.effective_date === "12/03/2026", vx);
check("no value means no key", !("contractor_phone" in prefillValues(company, { ...worker, phone: null })));
const tplFields = [
  { id: "11", type: "TEXT", label: "paylink.requester" },
  { id: "12", type: "text", label: "paylink.tin" },
  { id: "13", type: "signature", label: "paylink.company_name" },
  { id: "14", type: "text", label: "Business name" },
  { id: "15", type: "number", label: "paylink.employee_number" },
];
const pf = buildPrefillFields(tplFields, { ...v });
check("prefill fills only labelled text/number fields, never a tax id or signature", JSON.stringify(pf.map((f) => f.id)) === JSON.stringify(["11", "15"]), pf);
check("prefill types are lower-case for the Documenso API", pf.every((f) => f.type === f.type.toLowerCase()));

// ── capture ──────────────────────────────────────────────────────────────────
const f = (label: string, value: string | null, recipientId = "2") => ({ id: label, type: "text", label, recipientId, value, inserted: true });
const decisions = decideCaptures(
  [f("paylink.address", "9 Oak Ave"), f("paylink.city", "springfield "), f("paylink.state", "il"), f("paylink.zip", "627011234"),
   f("paylink.phone", "+1 555 555 0100"), f("paylink.business_name", "Ana Builds"), f("paylink.legal_name", "Ana M. Lopez"),
   f("paylink.ssn", "123-45-6789"), f("paylink.address2", "Unit 4", "1"), f("paylink.city", "Elsewhere")],
  { first_name: "Ana", last_name: "Lopez", address: "1 Elm St", address_2: null, city: "Springfield", state: "", zip: null, phone: "(555) 555-0100" },
  new Set(["2"]),
);
const by = Object.fromEntries(decisions.map((d) => [d.key, d]));
check("different street → conflict (record not changed)", by.address?.outcome === "conflict");
check("same city (case/space) → matched", by.city?.outcome === "matched");
check("empty state → applied, upper-cased", by.state?.outcome === "applied" && by.state.value === "IL");
check("ZIP+4 normalized and applied", by.zip?.outcome === "applied" && by.zip.value === "62701-1234");
check("phone compared by digits → matched", by.phone?.outcome === "matched");
check("business name has no worker column → recorded", by.business_name?.outcome === "recorded");
check("legal name differing from record → conflict", by.legal_name?.outcome === "conflict");
check("an SSN-labelled field is never captured", !decisions.some((d) => /ssn|tin|ein/.test(d.key)) && !JSON.stringify(decisions).includes("123-45-6789"));
check("company representative's fields are ignored", !by.address2);
check("first value of a repeated key wins", decisions.filter((d) => d.key === "city").length === 1);
check("normalizeCaptured trims control chars and caps length", normalizeCaptured("address", "a\u0000b".padEnd(400, "x"))!.length === 300);

// ── input ────────────────────────────────────────────────────────────────────
check("phone: US 10 digits formatted", normalizePhone("555.555.0100") === "(555) 555-0100");
check("phone: +1 prefix accepted", normalizePhone("+1 (555) 555-0100") === "(555) 555-0100");
check("phone: international kept as +digits", normalizePhone("+44 20 7946 0958") === "+442079460958");
check("phone: letters / too short refused", normalizePhone("555-CALL-NOW") === null && normalizePhone("12345") === null);
const ok = normalizeFullInput({ firstName: " Ana ", lastName: "Lopez", email: "ANA@Example.Test", phone: "5555550100", companyId: "co_1", role: "admin" });
check("full input: trimmed, email lower-cased, extra keys dropped",
  ok.ok && JSON.stringify(ok.value) === JSON.stringify({ firstName: "Ana", lastName: "Lopez", email: "ana@example.test", phone: "(555) 555-0100", companyId: "co_1", contractorKind: "invoice" }), ok);
check("full input: contractor type hourly accepted, unknown type refused",
  (normalizeFullInput({ firstName: "A", lastName: "B", email: "a@b.co", phone: "5555550100", companyId: "c", contractorKind: "hourly" }) as any).value?.contractorKind === "hourly"
  && !normalizeFullInput({ firstName: "A", lastName: "B", email: "a@b.co", phone: "5555550100", companyId: "c", contractorKind: "salary" }).ok);
check("full input: phone required", !normalizeFullInput({ firstName: "A", lastName: "B", email: "a@b.co", companyId: "c" }).ok);
check("full input: company required and id-shaped", !normalizeFullInput({ firstName: "A", lastName: "B", email: "a@b.co", phone: "5555550100", companyId: "x' OR 1=1" }).ok);

// ── security shape ───────────────────────────────────────────────────────────
const routes = read("server/routes.ts");
const full = read("server/contractor-onboarding/full.ts");
const esign = read("server/contractor-onboarding/esign.ts");
const complete = read("server/contractor-onboarding/esign-complete.ts");
const capture = read("server/contractor-onboarding/capture.ts");
const mig = read("migrations/0048_contractor_full_onboarding.sql");
check("POST full: admin + CSRF + demo block", /app\.post\("\/api\/contractor-onboarding\/full", requireAuth, requireRole\("admin"\), requireCsrfToken, blockDemoWrites/.test(routes));
check("POST resolve: admin + CSRF + demo block", /app\.post\("\/api\/contractor-onboarding\/captures\/:captureId\/resolve", requireAuth, requireRole\("admin"\), requireCsrfToken, blockDemoWrites/.test(routes));
check("chosen company is authorized against the admin's own list before anything is created",
  full.indexOf("listOnboardingCompanies(user)") > 0 && full.indexOf("listOnboardingCompanies(user)") < full.indexOf("createContractorForOnboarding("));
const roles = read("server/contractor-onboarding/roles.ts");
check("company list = home company for every admin-equivalent role, or an admin/owner grant",
  /ONBOARDING_ADMIN_ROLES as readonly string\[\]\)\.includes/.test(full) && /a\.role IN \(\$\{roleList\(ONBOARDING_GRANT_ROLES\)\}\)/.test(full)
  && /"owner"/.test(roles) && /"tenant_admin"/.test(roles) && !/platform_/.test(roles.replace(/\/\*[\s\S]*?\*\//g, "")));
check("account setup is required only for a contractor acting for themselves, not for an administrator's send", /setup\?\.status !== "completed" && args\.actor\.type === "worker"/.test(esign));
check("company representative signs first, contractor second", /signingOrder: 1 \},\s*\{ \.\.\.contractor, signingOrder: 2 \}/.test(esign));
check("representative = the onboarding's creator first, and only with signing authority",
  /chooseSigner\(tx, o\.company_id, \[o\.created_by_user_id,/.test(esign) && /JOIN users u ON u\.id = s\.user_id/.test(read("server/contractor-onboarding/signing-authority.ts")) && !/countersigner_user_id/.test(esign));
check("completion also requires the representative's signature", /countersigner_mismatch/.test(complete));
check("capture writes only fixed worker columns (sql.raw from a constant map)", /sql\.raw\(col\)/.test(capture) && /const WORKER_COLUMN/.test(capture) && !/sql\.raw\([^c]/.test(capture));
check("capture never overwrites a filled column", /COALESCE\(TRIM\(\$\{sql\.raw\(col\)\}\), ''\) = ''/.test(capture));
check("capture/audit/logs carry no values", !/console\.[a-z]+\([^)]*value/.test(capture) && /keys: decisions\.map\(\(d\) => \(\{ key: d\.key, outcome: d\.outcome \}\)\)/.test(capture));
check("0048 is additive and whitelists keys without any tax id", !/\b(DROP|TRUNCATE|DELETE FROM|RENAME)\b/i.test(mig.replace(/--.*$/gm, ""))
  && /ck_cofc_key/.test(mig) && !/'(ssn|tin|ein|tax_id)'/.test(mig) && /'0048'/.test(mig));

// ── the reported crash: Radix <SelectItem value=""> ─────────────────────────
for (const p of ["client/src/pages/onboarding-admin.tsx", "client/src/pages/settings.tsx", "client/src/pages/contractor-hub.tsx",
                 "client/src/components/contractor-onboarding/esign-templates-card.tsx"])
  check(`no empty-value SelectItem in ${p}`, !/<SelectItem[^>]*value=""/.test(read(p)));
const hub = read("client/src/pages/contractor-hub.tsx");
check("hub: New Onboarding shows name, email, phone, company and contractor type, and no existing-worker picker",
  ["input-full-first-name", "input-full-last-name", "input-full-email", "input-full-phone", "select-full-company", "select-full-contractor-type"].every((t) => hub.includes(t))
  && !hub.includes("select-new-onboarding-worker") && !hub.includes("select-new-onboarding-package"));
check("hub: Full posts to the new endpoint", /"\/api\/contractor-onboarding\/full"/.test(hub));

console.log(`\ncontractor full onboarding static: ${passed} passed${failed ? `, ${failed} failed` : ""}`);
process.exit(failed ? 1 : 0);
