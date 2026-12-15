/**
 * Check PDFs: company icon + vendor check date — unit + static guards.
 * Run: npx tsx tests/check-icon-and-date-static.test.ts
 *
 * Unit:   checkBrandImageUrl (icon first, logo fallback), checkDateYmd /
 *         vendorCheckDisplayDate (Los Angeles calendar day, never "N/A"),
 *         paymentCheckDate (original issue date of a recorded payment).
 * Static: every renderCheckPdf caller passes checkImageUrl: checkBrandImageUrl(...);
 *         no caller passes logo_url directly; vendor checks print checkDate;
 *         every issued/replayed/reprinted vendor render passes paymentCheckDate.
 * The real render (PDF bytes, image + text) is tests/check-icon-and-date-render-db.test.ts.
 */
import fs from "node:fs";
import { checkBrandImageUrl } from "../server/company-branding";
import { checkDateYmd, formatCheckDate, paymentCheckDate, vendorCheckDisplayDate } from "../server/check-date";

let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, detail?: string) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`); }
};

console.log("checkBrandImageUrl");
ok("icon wins over logo (snake_case row)", checkBrandImageUrl({ icon_url: "/uploads/i.png", logo_url: "/uploads/l.png" }) === "/uploads/i.png");
ok("icon wins over logo (camelCase)", checkBrandImageUrl({ iconUrl: "/uploads/i.png", logoUrl: "/uploads/l.png" }) === "/uploads/i.png");
ok("empty icon falls back to logo", checkBrandImageUrl({ icon_url: "", logo_url: "/uploads/l.png" }) === "/uploads/l.png");
ok("whitespace icon falls back to logo", checkBrandImageUrl({ icon_url: "   ", logo_url: "/uploads/l.png" }) === "/uploads/l.png");
ok("null icon falls back to logo", checkBrandImageUrl({ icon_url: null, logo_url: "/uploads/l.png" }) === "/uploads/l.png");
ok("neither → empty string", checkBrandImageUrl({ icon_url: null, logo_url: null }) === "");
ok("null company → empty string", checkBrandImageUrl(null) === "");

console.log("\ncheck dates");
ok("formatCheckDate YYYY-MM-DD → MM/DD/YYYY", formatCheckDate("2026-03-04") === "03/04/2026");
ok("formatCheckDate rejects impossible dates", formatCheckDate("2026-02-30") === null && formatCheckDate("not-a-date") === null && formatCheckDate(null) === null);
// 2026-12-16 05:30 UTC is still the evening of 12/15 in Los Angeles (PST, UTC-8).
const eveningPacific = new Date("2026-12-16T05:30:00Z");
ok("checkDateYmd uses the Los Angeles calendar day, not UTC", checkDateYmd(eveningPacific) === "2026-12-15", String(checkDateYmd(eveningPacific)));
ok("summer (PDT, UTC-7) too", checkDateYmd(new Date("2026-07-05T06:59:00Z")) === "2026-07-04");
ok("vendor check with checkDate prints it", vendorCheckDisplayDate("2026-03-04", eveningPacific) === "03/04/2026");
ok("vendor check without checkDate prints today (LA), not N/A", vendorCheckDisplayDate(undefined, eveningPacific) === "12/15/2026");
ok("vendor check with an invalid checkDate prints today, not N/A", vendorCheckDisplayDate("garbage", eveningPacific) === "12/15/2026");
const todayLa = formatCheckDate(checkDateYmd())!;
ok(`vendor check with no checkDate prints today's MM/DD/YYYY (${todayLa})`, /^\d{2}\/\d{2}\/\d{4}$/.test(vendorCheckDisplayDate(null)) && vendorCheckDisplayDate(null) === todayLa);
ok("paymentCheckDate: issued_at of the original payment (reprints keep it)",
  paymentCheckDate({ issued_at: new Date("2026-03-04T20:00:00Z"), created_at: new Date("2026-03-09T20:00:00Z") }) === "2026-03-04");
ok("paymentCheckDate: created_at when there is no issued_at (contractor_payments)",
  paymentCheckDate({ created_at: new Date("2026-03-05T03:00:00Z") }) === "2026-03-04");
ok("paymentCheckDate: no row → null (renderer then prints today)", paymentCheckDate(null) === null);

console.log("\nrenderer + callers (server/routes.ts)");
const routes = fs.readFileSync("server/routes.ts", "utf8");
const renderCalls = [...routes.matchAll(/await renderCheckPdf\(\{/g)].length;
const helperCompanies = [...routes.matchAll(/checkImageUrl: checkBrandImageUrl\((co|coRow|company)\)/g)].length;
ok("renderCheckPdf is called from 6 places (expense, contractor invoice, calibration, payroll print, batch, reprint)", renderCalls === 6, `found ${renderCalls}`);
// calibration (company: null) and the batch call (company: coNorm) don't build the object inline.
ok("every company object built for a check uses checkBrandImageUrl (5 builders)", helperCompanies === 5, `found ${helperCompanies}`);
ok("no check caller passes companies.logo_url straight through",
  !/logoUrl: (co|coRow|company)\.logo_url/.test(routes));
const rStart = routes.indexOf("async function renderCheckPdf(");
const renderer = routes.slice(rStart, routes.indexOf("\n  }\n", routes.indexOf("drawGuide(logoX, logoBot", rStart)));
ok("renderer reads the icon-first image (checkImageUrl / checkBrandImageUrl)",
  renderer.includes("(company as any)?.checkImageUrl") && renderer.includes("checkBrandImageUrl(company)") &&
  !renderer.includes("(company as any)?.logo_url || (company as any)?.logoUrl"));
ok("renderer loads local uploads with the shared PNG/JPEG reader", renderer.includes("readLocalCompanyImage(resolvedUploadDir, coLogoUrl)"));
ok("image still fits the same 0.35in box without stretching",
  renderer.includes("const logoW  = Math.round(0.35 * 72);") && renderer.includes("fitImageInBox(logoImg.width, logoImg.height, { x: logoX, y: logoBot, width: logoW, height: logoH })"));
ok("vendor checks print checkDate (else today, LA); payroll keeps run.payDate",
  routes.includes("? vendorCheckDisplayDate(params.vendorCheck.checkDate)\n        : fmtDate(run?.payDate);"));
ok("vendorCheck params declare optional checkDate", /vendorCheck\?: \{[\s\S]{0,400}checkDate\?: string \| null;/.test(routes));

const expenseCalls = [...routes.matchAll(/renderExpenseCheckPdf\(ctx, \{[^\n]*\}\)/g)].map((m) => m[0]);
const contractorCalls = [...routes.matchAll(/buildContractorInvoiceCheckPdf\((?:invoiceId|String\(pay\.invoice_id\)), req, \{[^\n]*\}\)/g)].map((m) => m[0]);
ok("found the 4 issued/replay/reprint expense renders", expenseCalls.filter((c) => c.includes("reference_number")).length === 4, `found ${expenseCalls.length}`);
ok("every issued expense render passes paymentCheckDate(<payment row>)",
  expenseCalls.filter((c) => c.includes("reference_number")).every((c) => /checkDate: paymentCheckDate\((priorByKey|committed|issued\.payment|pay)\)/.test(c)));
ok("found the 4 issued/replay/reprint contractor renders", contractorCalls.filter((c) => c.includes("reference_number") || c.includes("issued.checkNumber")).length === 4, `found ${contractorCalls.length}`);
ok("every issued contractor render passes paymentCheckDate(<payment row>)",
  contractorCalls.every((c) => /checkDate: paymentCheckDate\((priorByKey|committed|issued\.payment|pay)\)/.test(c)));
ok("both vendor render helpers forward checkDate into vendorCheck",
  (routes.match(/checkDate: opts\.checkDate \?\? null,/g) ?? []).length === 2);

console.log("\nscope: invoices, proposals and pay stubs are untouched");
ok("pay stub PDF (/api/my/paystubs/:id/pdf) still prefers the logo", routes.includes("readLocalCompanyImage(resolvedUploadDir, company?.logoUrl || company?.iconUrl)"));
ok("checkBrandImageUrl is used only for checks", (routes.match(/checkBrandImageUrl\(/g) ?? []).length === 6);

console.log(`\n=== ${pass} passed, ${fail} failed ===`);
process.exit(fail === 0 ? 0 : 1);
