/**
 * Company logo on payment statements / receipts and report headers.
 * Pure: renders real PDFs with jsPDF, no DB.
 *
 * Run: npx tsx tests/company-logo-forms.test.ts
 */
import fs from "node:fs";
import path from "node:path";
import { renderPaymentDocumentPdf, type PaymentDocInput } from "../server/payment-documents";
import { fitHeaderLogo, type DocStyle, type StyleVariant } from "../server/contractor-pdf-style";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: string): void {
  if (ok) { console.log(`  ✓  ${name}`); passed++; }
  else { console.error(`  ✗  ${name}${detail ? ` — ${detail}` : ""}`); failed++; }
}

// 4x2 px PNG (wide logo)
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAEElEQVR4nGM4oaEBRwzIHAB22gjB9Lr9UAAAAABJRU5ErkJggg==", "base64");

const style = (variant: StyleVariant): DocStyle => ({ variant, primaryRgb: [13, 148, 136], secondaryRgb: [37, 99, 235], businessName: null, footerText: null, logoPath: null });
const input = (variant: StyleVariant, logo: PaymentDocInput["companyLogo"], copy: "payee" | "company" = "payee"): PaymentDocInput => ({
  copy, payeeKind: "contractor", style: style(variant),
  company: { name: "Adiken Test Co", addressLines: ["1 Main St", "Austin, TX 78701"] },
  companyLogo: logo,
  payee: { name: "Casey Contractor", addressLines: [] },
  reference: { documentNumberLabel: "Payment on Invoice #1042" },
  payment: { paymentId: "p1", method: "check", methodLabel: "Check", amountPaid: 250, paymentDate: "December 4, 2026", checkNumber: "1001" },
  balances: { approvedAmount: 500, amountPaidToDate: 250, remainingBalance: 250 },
});
const hasImage = (bytes: Uint8Array) => /\/Subtype\s*\/Image/.test(Buffer.from(bytes).toString("latin1"));

async function main() {
  console.log("\n— payment statements and receipts —");
  for (const v of ["modern", "classic", "minimal"] as const) {
    for (const copy of ["payee", "company"] as const) {
      const withLogo = await renderPaymentDocumentPdf(input(v, { bytes: PNG, type: "png" }, copy));
      check(`${v} ${copy} copy embeds the company logo`, hasImage(withLogo));
    }
    const without = await renderPaymentDocumentPdf(input(v, null));
    check(`${v} without a logo renders text-only (unchanged)`, !hasImage(without) && Buffer.from(without).toString("latin1").startsWith("%PDF"));
  }
  const corrupt = await renderPaymentDocumentPdf(input("modern", { bytes: Buffer.from("not a png at all"), type: "png" }));
  check("corrupt logo bytes fall back to text-only, no crash", !hasImage(corrupt));

  console.log("\n— logo fit —");
  const f = fitHeaderLogo({ width: 400, height: 100 }, { x: 11, y: 4, w: 28, h: 20 });
  check("wide logo keeps aspect ratio inside the box", Math.abs(f.w - 28) < 1e-9 && Math.abs(f.h - 7) < 1e-9 && f.y > 4);

  console.log("\n— wiring (static) —");
  const routes = fs.readFileSync(path.join(process.cwd(), "server", "routes.ts"), "utf8");
  check("payment document routes pass the payer company's logo", (routes.match(/companyLogo: co\.logo,/g) ?? []).length === 2);
  check("logo comes from the payer company row via the safe local reader", /readLocalCompanyImage\(resolvedUploadDir, co\.logo_url \|\| co\.icon_url\)/.test(routes));
  const tpl = fs.readFileSync(path.join(process.cwd(), "client", "src", "components", "report-template.tsx"), "utf8");
  check("report header renders the company logo", tpl.includes("img-report-company-logo"));
  for (const r of ["payroll-register-report", "payroll-summary-report", "timesheet-report"]) {
    const src = fs.readFileSync(path.join(process.cwd(), "client", "src", "components", "reports", `${r}.tsx`), "utf8");
    check(`${r} passes logoUrl to the header`, src.includes("logoUrl: company.logoUrl"));
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
