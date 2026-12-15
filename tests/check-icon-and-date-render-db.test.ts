/**
 * Vendor/expense check PDFs — real render through the running server.
 *
 * 1. The check face uses the company ICON (icon_url), falling back to the logo
 *    only when no icon is set (checkBrandImageUrl).
 * 2. Vendor checks no longer print "Date: N/A": a preview prints today's date
 *    (America/Los_Angeles); a reprint of an issued payment prints the date the
 *    payment was issued, not the reprint date.
 *
 * Boots server/index.ts against a disposable database, seeds synthetic
 * fixtures (no real company, bank or payee), renders via
 *   GET /api/expenses/:id/print-check?preview=1      (preview, no check number)
 *   GET /api/expense-payments/:paymentId/check        (reprint of an issued check)
 * and inspects the PDF: embedded image dimensions (pdf-lib) and text
 * (pdftotext, when installed). Rendered PDFs are written to
 * check-evidence-output/check-icon-date/ (gitignored) for visual review.
 *
 * Run: TEST_DATABASE_URL=postgresql://user@host:port/disposable_db npx tsx tests/check-icon-and-date-render-db.test.ts
 */
import { Pool } from "pg";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import bcrypt from "bcrypt";
import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { startTestServer, login, type TestServer } from "../scripts/cross-tenant-negative-tests/server-harness";
import { checkDateYmd, formatCheckDate } from "../server/check-date";

const FORBIDDEN_PATTERNS = [/staging/i, /production/i, /^prod$/i, /apppaylinkstaging/i, /apppaylinkmain/i];

let passed = 0, failed = 0;
const check = (name: string, ok: boolean, detail?: string) => {
  if (ok) { console.log(`  ✓  ${name}`); passed++; }
  else { console.error(`  ✗  ${name}${detail ? ` — ${detail}` : ""}`); failed++; }
};

/** Minimal solid-colour RGB PNG (no image library needed). */
function solidPng(w: number, h: number, rgb: [number, number, number]): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: w }, () => Buffer.from(rgb)))]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** Width×height of every image XObject embedded in the PDF. */
async function embeddedImageSizes(pdf: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(pdf);
  const sizes: string[] = [];
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream && obj.dict.get(PDFName.of("Subtype")) === PDFName.of("Image")) {
      sizes.push(`${obj.dict.get(PDFName.of("Width"))}x${obj.dict.get(PDFName.of("Height"))}`);
    }
  }
  return sizes;
}

function pdfText(pdf: Uint8Array, dir: string, name: string): string | null {
  const file = path.join(dir, name);
  fs.writeFileSync(file, pdf);
  const r = spawnSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout : null;
}

async function getPdf(base: string, cookie: string, url: string): Promise<{ status: number; bytes: Uint8Array; body: string }> {
  const res = await fetch(`${base}${url}`, { headers: { cookie } });
  const bytes = new Uint8Array(await res.arrayBuffer());
  return { status: res.status, bytes, body: res.status === 200 ? "" : Buffer.from(bytes).toString("utf8").slice(0, 300) };
}

async function main() {
  const testDatabaseUrl = process.env.TEST_DATABASE_URL;
  if (!testDatabaseUrl) {
    console.log("TEST_DATABASE_URL not set — skipping check icon/date render tests (0 run).");
    return;
  }
  for (const p of FORBIDDEN_PATTERNS) {
    if (p.test(testDatabaseUrl)) throw new Error("TEST_DATABASE_URL looks like staging/production. Refusing to run.");
  }
  if (process.env.DATABASE_URL && process.env.DATABASE_URL === testDatabaseUrl) {
    throw new Error("TEST_DATABASE_URL is identical to DATABASE_URL. Refusing.");
  }

  const outDir = path.join(process.cwd(), "check-evidence-output", "check-icon-date");
  fs.mkdirSync(outDir, { recursive: true });
  // Synthetic uploads root for the fixture images; the server reads UPLOAD_DIR.
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "check-icon-date-uploads-"));
  process.env.UPLOAD_DIR = uploadDir;

  const pool = new Pool({ connectionString: testDatabaseUrl, max: 4 });
  const sfx = crypto.randomBytes(4).toString("hex");
  const companyId = crypto.randomUUID();
  let server: TestServer | undefined;

  try {
    const dbName = (await pool.query("SELECT current_database() AS n")).rows[0]?.n as string;
    if (FORBIDDEN_PATTERNS.some((p) => p.test(dbName))) throw new Error(`current_database()="${dbName}" looks protected. Refusing.`);

    // Square icon 64×64 and wide logo 320×64 — distinct sizes identify which one was embedded.
    const brandDir = path.join(uploadDir, "company-branding", companyId);
    fs.mkdirSync(brandDir, { recursive: true });
    fs.writeFileSync(path.join(brandDir, "icon.png"), solidPng(64, 64, [200, 30, 30]));
    fs.writeFileSync(path.join(brandDir, "logo.png"), solidPng(320, 64, [30, 30, 200]));
    const iconUrl = `/uploads/company-branding/${companyId}/icon.png`;
    const logoUrl = `/uploads/company-branding/${companyId}/logo.png`;

    await pool.query(
      `INSERT INTO companies (id, name, address, city, state, zip, phone, subscription_status, icon_url, logo_url)
       VALUES ($1,$2,'100 Synthetic Way, Suite 4','Sampletown','CA','90000','555-0100','active',$3,$4)`,
      [companyId, `Zz Check Icon Co ${sfx}`, iconUrl, logoUrl],
    );
    await pool.query(
      `INSERT INTO remittance_sources (id, company_id, name, type, status, routing_number, account_number, institution, last_check_number)
       VALUES ($1,$2,'Synthetic Operating','check','enabled','011000015','000123456789','Synthetic Test Bank',1000)`,
      [crypto.randomUUID(), companyId],
    );
    const workerId = crypto.randomUUID();
    await pool.query(`INSERT INTO workers (id, company_id, first_name, last_name) VALUES ($1,$2,'Zz','Submitter')`, [workerId, companyId]);
    const expenseId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO expenses (id, company_id, submitter_id, expense_date, vendor, description, amount, status, payment_status)
       VALUES ($1,$2,$3,CURRENT_DATE,'Synthetic Supply Co','Synthetic supplies','2232.00','approved','unpaid')`,
      [expenseId, companyId, workerId],
    );

    const pw = crypto.randomBytes(10).toString("hex");
    const username = `zz_check_admin_${sfx}`;
    await pool.query(
      `INSERT INTO users (id, username, password, role, company_id, is_active) VALUES ($1,$2,$3,'admin',$4,true)`,
      [crypto.randomUUID(), username, await bcrypt.hash(pw, 10), companyId],
    );

    server = await startTestServer(testDatabaseUrl);
    const base = server.baseUrl;
    const session = await login(base, username, pw);

    console.log("\n── 1. Preview (no check number, no checkDate) ──");
    const todayBefore = formatCheckDate(checkDateYmd())!;
    const preview = await getPdf(base, session.cookie, `/api/expenses/${expenseId}/print-check?preview=1&payeeName=Synthetic%20Supply%20Co`);
    const todayAfter = formatCheckDate(checkDateYmd())!;
    check("preview renders (200)", preview.status === 200, `status=${preview.status} ${preview.body}`);
    if (preview.status === 200) {
      const sizes = await embeddedImageSizes(preview.bytes);
      check("check embeds the square company ICON (64x64)", sizes.includes("64x64"), `images=${sizes.join(",")}`);
      check("check does NOT embed the wide logo (320x64)", !sizes.includes("320x64"), `images=${sizes.join(",")}`);
      const text = pdfText(preview.bytes, outDir, "preview-icon-today.pdf");
      if (text === null) {
        console.log("  (pdftotext not installed — date text checks skipped)");
      } else {
        check(`preview prints today's Los Angeles date (${todayBefore})`, text.includes(todayBefore) || text.includes(todayAfter));
        check('preview has no "Date: N/A"', !/Date:\s*N\/A/.test(text));
        check("preview has no N/A date anywhere", !/\bN\/A\b/.test(text), text.match(/.{0,40}N\/A.{0,20}/)?.[0]);
      }
    }

    console.log("\n── 2. Reprint of an issued check (payment recorded 2026-03-04) ──");
    // An issued check recorded on 2026-03-04 (Los Angeles). 20:00 UTC = 12:00 PST.
    const paymentId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO expense_payments (id, company_id, expense_id, amount, payment_method, status, reference_number, issued_at, created_at)
       VALUES ($1,$2,$3,'2232.00','check','completed','1001','2026-03-04 20:00:00+00','2026-03-04 20:00:00+00')`,
      [paymentId, companyId, expenseId],
    );
    const reprint = await getPdf(base, session.cookie, `/api/expense-payments/${paymentId}/check`);
    check("reprint renders (200)", reprint.status === 200, `status=${reprint.status} ${reprint.body}`);
    if (reprint.status === 200) {
      const text = pdfText(reprint.bytes, outDir, "reprint-original-date.pdf");
      if (text !== null) {
        check("reprint prints the original issue date 03/04/2026", text.includes("03/04/2026"));
        check(`reprint does NOT print today's date (${todayBefore})`, !text.includes(todayBefore));
        check('reprint has no "Date: N/A"', !/Date:\s*N\/A/.test(text));
      }
    }

    console.log("\n── 3. No icon set → falls back to the logo ──");
    await pool.query(`UPDATE companies SET icon_url = NULL WHERE id = $1`, [companyId]);
    const logoOnly = await getPdf(base, session.cookie, `/api/expenses/${expenseId}/print-check?preview=1&payeeName=Synthetic%20Supply%20Co`);
    check("logo-only preview renders (200)", logoOnly.status === 200, `status=${logoOnly.status} ${logoOnly.body}`);
    if (logoOnly.status === 200) {
      const sizes = await embeddedImageSizes(logoOnly.bytes);
      check("falls back to the wide logo (320x64) when icon_url is empty", sizes.includes("320x64"), `images=${sizes.join(",")}`);
      fs.writeFileSync(path.join(outDir, "preview-logo-fallback.pdf"), logoOnly.bytes);
    }
    console.log(`\n  PDFs written to ${outDir}`);
  } finally {
    if (server) await server.stop().catch(() => {});
    await pool.query(`DELETE FROM expense_payments WHERE company_id = $1`, [companyId]).catch(() => {});
    await pool.query(`DELETE FROM expense_approval_actions WHERE company_id = $1`, [companyId]).catch(() => {});
    await pool.query(`DELETE FROM expenses WHERE company_id = $1`, [companyId]).catch(() => {});
    await pool.query(`DELETE FROM users WHERE company_id = $1`, [companyId]).catch(() => {});
    await pool.query(`DELETE FROM workers WHERE company_id = $1`, [companyId]).catch(() => {});
    await pool.query(`DELETE FROM remittance_sources WHERE company_id = $1`, [companyId]).catch(() => {});
    await pool.query(`DELETE FROM companies WHERE id = $1`, [companyId]).catch(() => {});
    await pool.end();
    fs.rmSync(uploadDir, { recursive: true, force: true });
  }

  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
