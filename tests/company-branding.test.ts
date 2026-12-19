/**
 * Company logo / icon helpers (server/company-branding.ts) plus static checks
 * that every payroll check render path passes the company logo.
 *
 * Run: npx tsx tests/company-branding.test.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  sniffBrandingImageType, isAllowedCompanyBrandingValue, readLocalCompanyImage,
  storeCompanyBrandingImage, fitImageInBox, parseBrandingKind, isSafeCompanyIdSegment,
} from "../server/company-branding";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: string): void {
  if (ok) { console.log(`  ✓  ${name}`); passed++; }
  else { console.error(`  ✗  ${name}${detail ? ` — ${detail}` : ""}`); failed++; }
}

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const CO = "11111111-2222-3333-4444-555555555555";
const OTHER = "99999999-2222-3333-4444-555555555555";

async function main() {
  console.log("\n— format sniffing —");
  check("PNG recognised", sniffBrandingImageType(PNG) === "png");
  check("JPEG recognised", sniffBrandingImageType(JPG) === "jpg");
  check("SVG rejected", sniffBrandingImageType(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>")) === null);
  check("HEIC rejected", sniffBrandingImageType(Buffer.from("\0\0\0\x18ftypheic\0\0\0\0", "binary")) === null);
  check("WebP rejected", sniffBrandingImageType(Buffer.from("RIFF\0\0\0\0WEBPVP8 ", "binary")) === null);
  check("empty rejected", sniffBrandingImageType(Buffer.alloc(0)) === null);
  check("kind parsing", parseBrandingKind("logo") === "logo" && parseBrandingKind("icon") === "icon" && parseBrandingKind("bank") === null);
  check("company id segment guard", isSafeCompanyIdSegment(CO) && !isSafeCompanyIdSegment("../x") && !isSafeCompanyIdSegment("a/b"));

  console.log("\n— write-time tenant guard for logo_url / icon_url —");
  const own = `/uploads/company-branding/${CO}/logo-1-abc.png`;
  check("own branding file allowed", isAllowedCompanyBrandingValue(own, CO, null));
  check("own branding file as absolute URL allowed", isAllowedCompanyBrandingValue(`https://mypaylink.app${own}?v=2`, CO, null));
  check("clearing allowed", isAllowedCompanyBrandingValue("", CO, own) && isAllowedCompanyBrandingValue(null, CO, own));
  check("stored legacy value echoed back allowed", isAllowedCompanyBrandingValue("/uploads/1700-1.png", CO, "/uploads/1700-1.png"));
  check("another company's branding file rejected", !isAllowedCompanyBrandingValue(`/uploads/company-branding/${OTHER}/logo-1-abc.png`, CO, null));
  check("arbitrary upload (e.g. a W-9 scan) rejected", !isAllowedCompanyBrandingValue("/uploads/1700-2.png", CO, null));
  check("same file via absolute URL rejected", !isAllowedCompanyBrandingValue("https://mypaylink.app/uploads/1700-2.png", CO, null));
  check("traversal out of own folder rejected", !isAllowedCompanyBrandingValue(`/uploads/company-branding/${CO}/../${OTHER}/a.png`, CO, null));
  check("plain http rejected", !isAllowedCompanyBrandingValue("http://example.com/logo.png", CO, null));
  check("external https logo allowed", isAllowedCompanyBrandingValue("https://cdn.example.com/logo.png", CO, null));
  check("non-string rejected", !isAllowedCompanyBrandingValue({}, CO, null));

  console.log("\n— storage + reading —");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "brand-"));
  try {
    const stored = await storeCompanyBrandingImage(root, CO, "logo", PNG);
    check("stored inside the company's own folder", stored.absPath.startsWith(path.join(fs.realpathSync(root), "company-branding", CO) + path.sep) || stored.absPath.startsWith(path.join(root, "company-branding", CO) + path.sep), stored.absPath);
    check("URL under the company prefix", stored.url.startsWith(`/uploads/company-branding/${CO}/logo-`) && stored.url.endsWith(".png"));
    let threw = false;
    try { await storeCompanyBrandingImage(root, CO, "logo", Buffer.from("<svg/>")); } catch { threw = true; }
    check("store refuses non PNG/JPEG", threw);
    threw = false;
    try { await storeCompanyBrandingImage(root, "../evil", "logo", PNG); } catch { threw = true; }
    check("store refuses unsafe company id", threw);
    const read = await readLocalCompanyImage(root, stored.url);
    check("readLocalCompanyImage reads stored logo", read?.type === "png" && read.bytes.equals(PNG));
    check("reads absolute-URL form", (await readLocalCompanyImage(root, `https://app.example${stored.url}?v=1`))?.type === "png");
    fs.writeFileSync(path.join(root, "notimage.png"), "not an image");
    check("non-image bytes → null", (await readLocalCompanyImage(root, "/uploads/notimage.png")) === null);
    check("traversal → null", (await readLocalCompanyImage(root, "/uploads/../../etc/passwd")) === null);
    check("encoded traversal → null", (await readLocalCompanyImage(root, "/uploads/%2e%2e/%2e%2e/etc/passwd")) === null);
    check("missing → null", (await readLocalCompanyImage(root, "/uploads/nope.png")) === null);
    check("remote URL → null (never read from disk)", (await readLocalCompanyImage(root, "https://cdn.example.com/logo.png")) === null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }

  console.log("\n— aspect-preserving fit —");
  const wide = fitImageInBox(400, 100, { x: 0, y: 0, width: 50, height: 50 });
  check("wide logo keeps aspect inside box", Math.abs(wide.width - 50) < 1e-9 && Math.abs(wide.height - 12.5) < 1e-9 && Math.abs(wide.y - 18.75) < 1e-9);
  const tall = fitImageInBox(100, 400, { x: 10, y: 10, width: 72, height: 56 });
  check("tall logo keeps aspect inside box", Math.abs(tall.height - 56) < 1e-9 && Math.abs(tall.width - 14) < 1e-9 && tall.x > 10);

  console.log("\n— every payroll check render path carries the company image, icon first (static) —");
  const routes = fs.readFileSync(path.join(process.cwd(), "server", "routes.ts"), "utf8");
  const checkCompanyObjects = routes.match(/company: company \? \{ name: company\.name, address: company\.address[^}]*\}/g) ?? [];
  check("payroll check + reprint pass the icon-first image", checkCompanyObjects.length >= 2 && checkCompanyObjects.every((m) => m.includes("checkImageUrl: checkBrandImageUrl(company)")), `${checkCompanyObjects.length} sites`);
  const coNorms = routes.match(/const coNorm\s*=[^;]*;/g) ?? [];
  check("payroll packet (batch) passes the icon-first image", coNorms.length >= 1 && coNorms.every((m) => m.includes("checkImageUrl: checkBrandImageUrl(")), `${coNorms.length} sites`);
  check("check logo is aspect-fit, not stretched", /drawImage\(logoImg, fitImageInBox\(/.test(routes));
  check("paystub PDF draws the company logo", /readLocalCompanyImage\(resolvedUploadDir, company\?\.logoUrl/.test(routes));
  check("PATCH /api/companies/:id guards logo values", /isAllowedCompanyBrandingValue\(data\[field\], existing\.id/.test(routes));
  const schedule = fs.readFileSync(path.join(process.cwd(), "client", "src", "pages", "schedule.tsx"), "utf8");
  check("printed schedule shows the company logo", schedule.includes("img-schedule-print-logo"));

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
