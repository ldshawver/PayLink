/**
 * Contractor PDF styling — pure helpers + DB resolver for proposal/invoice PDFs.
 *
 * Style variants supported (mapped from contractor_templates.layout_variant):
 *   - 'modern'  : dual-color split header bar, totals filled with primary color
 *   - 'classic' : single solid header strip + centered company name, framed totals box
 *   - 'minimal' : no header fill — name in primary color with thin colored rule, plain totals
 *
 * All three variants honor contractor_branding.primary_color and secondary_color
 * when present, and fall back to PayLink defaults otherwise.
 */
import fs from "node:fs";
import path from "node:path";
import { db } from "./db";
import { sql } from "drizzle-orm";

export type StyleVariant = "modern" | "classic" | "minimal";
export type Rgb = [number, number, number];

export interface DocStyle {
  variant: StyleVariant;
  primaryRgb: Rgb;
  secondaryRgb: Rgb;
  businessName: string | null;
  footerText: string | null;
  /** Absolute or app-relative path to the contractor's logo (from contractor_branding.logo_path). Null when no logo uploaded. */
  logoPath: string | null;
  /** PNG/JPEG bytes of the posting company's logo, when one is set and readable (job-board documents only). */
  logoImage?: { data: Uint8Array; format: "PNG" | "JPEG" } | null;
}

const LOGO_MAX_BYTES = 2 * 1024 * 1024;
/**
 * Read a company logo for embedding. Only files inside <cwd>/uploads, PNG or
 * JPEG by magic bytes, up to 2 MB. Anything else → null (document renders
 * without a logo, never fails).
 */
export function loadCompanyLogo(logoPath: string | null | undefined, root = process.cwd()): { data: Uint8Array; format: "PNG" | "JPEG" } | null {
  try {
    if (!logoPath || typeof logoPath !== "string" || /^[a-z]+:/i.test(logoPath)) return null;
    const uploads = path.resolve(root, "uploads");
    const abs = path.resolve(root, logoPath.replace(/^\/+/, ""));
    if (!abs.startsWith(uploads + path.sep)) return null;
    const st = fs.statSync(abs);
    if (!st.isFile() || st.size === 0 || st.size > LOGO_MAX_BYTES) return null;
    const data = new Uint8Array(fs.readFileSync(abs));
    if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return { data, format: "PNG" };
    if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return { data, format: "JPEG" };
    return null;
  } catch {
    return null;
  }
}

const DEFAULT_PRIMARY: Rgb = [13, 148, 136];
const DEFAULT_SECONDARY: Rgb = [37, 99, 235];

export function hexToRgb(hex: string | null | undefined, fallback: Rgb): Rgb {
  if (!hex) return fallback;
  const m = String(hex).replace("#", "").trim().match(/^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) return fallback;
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

export function normalizeVariant(input: string | null | undefined): StyleVariant {
  const v = String(input || "").toLowerCase();
  if (v === "classic" || v === "minimal" || v === "modern") return v;
  return "modern";
}

/**
 * Resolve a document's style by joining the linked template's layout_variant and
 * the contractor's branding colors. Both inputs are optional; sensible defaults
 * are returned when records are missing. Pure-DB read — never throws on missing
 * rows.
 */
export async function resolveDocStyle(
  templateId: string | null | undefined,
  contractorWorkerId: string | null | undefined,
  companyId?: string | null,
  opts: { postingCompanyBranding?: boolean } = {},
): Promise<DocStyle> {
  let variant: StyleVariant = "modern";
  let businessName: string | null = null;
  let footerText: string | null = null;
  let primaryHex: string | null = null;
  let secondaryHex: string | null = null;
  let logoPath: string | null = null;

  if (templateId) {
    try {
      // Tenant-scoped lookup: only resolve global templates OR templates owned
      // by the same tenant. Cross-tenant template IDs silently fall back to
      // defaults rather than leaking another tenant's style.
      const t = companyId
        ? await db.execute(
            sql`SELECT layout_variant FROM contractor_templates
                WHERE id = ${templateId}
                  AND (is_global = TRUE OR company_id = ${companyId})
                LIMIT 1`,
          )
        : await db.execute(
            sql`SELECT layout_variant FROM contractor_templates
                WHERE id = ${templateId} AND is_global = TRUE LIMIT 1`,
          );
      const row = t.rows[0] as { layout_variant?: string } | undefined;
      variant = normalizeVariant(row?.layout_variant);
    } catch {
      /* leave default */
    }
  }
  // Job-board documents (proposal/invoice for work a company posted) carry the
  // POSTING company's optional logo and color. Unset → the existing style below.
  if (opts.postingCompanyBranding && companyId) {
    try {
      const cb = await db.execute(
        sql`SELECT accent_color, dba_name, legal_name, footer_text, logo_path
              FROM company_branding WHERE company_id = ${companyId} ORDER BY updated_at DESC NULLS LAST LIMIT 1`,
      );
      const row = cb.rows[0] as { accent_color?: string; dba_name?: string; legal_name?: string; footer_text?: string; logo_path?: string } | undefined;
      if (row && (row.accent_color || row.logo_path || row.dba_name || row.legal_name)) {
        return {
          variant,
          primaryRgb: hexToRgb(row.accent_color, DEFAULT_PRIMARY),
          secondaryRgb: hexToRgb(row.accent_color, DEFAULT_SECONDARY),
          businessName: row.dba_name || row.legal_name || null,
          footerText: row.footer_text || null,
          logoPath: row.logo_path || null,
          logoImage: loadCompanyLogo(row.logo_path),
        };
      }
    } catch {
      /* fall through to the existing style */
    }
  }
  if (contractorWorkerId) {
    try {
      const b = await db.execute(
        sql`SELECT business_name, primary_color, secondary_color, footer_text, logo_path
            FROM contractor_branding WHERE worker_id = ${contractorWorkerId} LIMIT 1`,
      );
      const br = b.rows[0] as
        | { business_name?: string; primary_color?: string; secondary_color?: string; footer_text?: string; logo_path?: string }
        | undefined;
      if (br) {
        businessName = br.business_name || null;
        primaryHex = br.primary_color || null;
        secondaryHex = br.secondary_color || null;
        footerText = br.footer_text || null;
        logoPath = br.logo_path || null;
      }
    } catch {
      /* leave defaults */
    }
  }

  return {
    variant,
    primaryRgb: hexToRgb(primaryHex, DEFAULT_PRIMARY),
    secondaryRgb: hexToRgb(secondaryHex, DEFAULT_SECONDARY),
    businessName,
    footerText,
    logoPath,
  };
}

/**
 * Minimal jsPDF surface used by header/totals helpers. Typed against the public
 * jsPDF API (no `any`) so the helpers stay testable without pulling jspdf as a
 * test-time dep.
 */
export interface PdfLike {
  setFillColor: (r: number, g: number, b: number) => void;
  setTextColor: (r: number, g: number, b: number) => void;
  setDrawColor: (r: number, g: number, b: number) => void;
  setLineWidth: (w: number) => void;
  setFontSize: (n: number) => void;
  setFont: (family: string, style?: string) => void;
  rect: (x: number, y: number, w: number, h: number, style?: string) => void;
  line: (x1: number, y1: number, x2: number, y2: number) => void;
  text: (text: string | string[], x: number, y: number, opts?: { align?: "left" | "center" | "right" | "justify" }, transform?: unknown) => void;
  /** jsPDF addImage; only needed when a header logo is passed. */
  addImage?: (data: Uint8Array, format: string, x: number, y: number, w: number, h: number) => void;
}

/** A company logo for the document header (pixel size used only for aspect ratio). */
export interface HeaderLogo { data: Uint8Array; format: "PNG" | "JPEG"; width: number; height: number }

/** Fit a logo into a box (mm), preserving aspect ratio, left-aligned and vertically centred. */
export function fitHeaderLogo(logo: { width: number; height: number }, box: { x: number; y: number; w: number; h: number }) {
  const scale = Math.min(box.w / logo.width, box.h / logo.height);
  const w = logo.width * scale, h = logo.height * scale;
  return { x: box.x, y: box.y + (box.h - h) / 2, w, h };
}

function drawHeaderLogo(doc: PdfLike, logo: HeaderLogo | null | undefined, box: { x: number; y: number; w: number; h: number }): number {
  if (!logo || !doc.addImage) return 0;
  try {
    const f = fitHeaderLogo(logo, box);
    doc.addImage(logo.data, logo.format, f.x, f.y, f.w, f.h);
    return f.w;
  } catch {
    return 0;
  }
}

/**
 * Render the document header for the chosen variant. Returns the Y coordinate
 * where body content should start.
 */
export function renderDocHeader(
  doc: PdfLike,
  pageWidth: number,
  style: DocStyle,
  opts: { displayName: string; documentTypeLabel: string; documentNumberLabel: string; dateLabel: string },
  logo?: HeaderLogo | null,
): number {
  const [pr, pg, pb] = style.primaryRgb;
  const [sr, sg, sb] = style.secondaryRgb;
  const { displayName, documentTypeLabel, documentNumberLabel, dateLabel } = opts;
  // An explicit logo wins; otherwise use the posting company's logo carried on
  // the style (job-board documents). Its pixel size isn't known, so it is fitted
  // as a square — the same box the job-board header used before.
  if (!logo && style.logoImage) logo = { ...style.logoImage, width: 1, height: 1 };

  if (style.variant === "modern") {
    doc.setFillColor(pr, pg, pb);
    doc.rect(0, 0, pageWidth, 28, "F");
    doc.setFillColor(sr, sg, sb);
    doc.rect(pageWidth * 0.6, 0, pageWidth * 0.4, 28, "F");
    // Logo sits on a white tile at the left of the bar; text shifts right of it.
    let tx = 14;
    if (logo && doc.addImage) {
      doc.setFillColor(255, 255, 255);
      doc.rect(10, 3, 30, 22, "F");
      const w = drawHeaderLogo(doc, logo, { x: 11, y: 4, w: 28, h: 20 });
      if (w > 0) tx = 44;
    }
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(18);
    doc.setFont("helvetica", "bold");
    doc.text(displayName, tx, 12);
    // Shifted right by the logo: a slightly smaller label keeps clear of the number/date column.
    doc.setFontSize(tx === 14 ? 10 : 8);
    doc.setFont("helvetica", "normal");
    doc.text(documentTypeLabel, tx, 20);
    doc.setFontSize(9);
    doc.text(dateLabel, pageWidth - 14, 12, { align: "right" });
    doc.text(documentNumberLabel, pageWidth - 14, 20, { align: "right" });
    doc.setTextColor(0, 0, 0);
    return 38;
  }

  if (style.variant === "classic") {
    doc.setFillColor(pr, pg, pb);
    doc.rect(0, 0, pageWidth, 14, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(11);
    doc.setFont("helvetica", "bold");
    doc.text(documentTypeLabel.toUpperCase(), pageWidth / 2, 9, { align: "center" });
    drawHeaderLogo(doc, logo, { x: 14, y: 17, w: 30, h: 17 });
    doc.setTextColor(0, 0, 0);
    doc.setFontSize(20);
    doc.setFont("helvetica", "bold");
    doc.text(displayName, pageWidth / 2, 26, { align: "center" });
    doc.setFontSize(9);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(80, 80, 80);
    doc.text(`${documentNumberLabel}    ${dateLabel}`, pageWidth / 2, 32, { align: "center" });
    doc.setDrawColor(pr, pg, pb);
    doc.setLineWidth(0.3);
    doc.line(14, 36, pageWidth - 14, 36);
    doc.setTextColor(0, 0, 0);
    return 44;
  }

  // minimal
  const lw = drawHeaderLogo(doc, logo, { x: 14, y: 6, w: 30, h: 18 });
  const mx = lw > 0 ? 14 + lw + 4 : 14;
  doc.setTextColor(pr, pg, pb);
  doc.setFontSize(20);
  doc.setFont("helvetica", "bold");
  doc.text(displayName, mx, 16);
  doc.setTextColor(120, 120, 120);
  doc.setFontSize(10);
  doc.setFont("helvetica", "normal");
  doc.text(documentTypeLabel, mx, 22);
  doc.setFontSize(9);
  doc.text(`${documentNumberLabel}  ·  ${dateLabel}`, pageWidth - 14, 16, { align: "right" });
  doc.setDrawColor(pr, pg, pb);
  doc.setLineWidth(0.3);
  doc.line(14, 26, pageWidth - 14, 26);
  doc.setTextColor(0, 0, 0);
  return 34;
}

/**
 * Render a totals block (subtotal/discount/tax/total) styled per variant.
 * Returns updated Y coordinate.
 */
export function renderTotalsBlock(
  doc: PdfLike,
  pageWidth: number,
  y: number,
  style: DocStyle,
  totals: { subtotal?: number; discount?: number; tax?: number; total: number; totalLabel?: string },
): number {
  const [pr, pg, pb] = style.primaryRgb;
  const totalLabel = totals.totalLabel || "Total";
  let cursor = y;

  doc.setFontSize(10);
  doc.setFont("helvetica", "normal");
  doc.setTextColor(0, 0, 0);
  if (totals.subtotal && totals.subtotal > 0) {
    doc.text(`Subtotal: $${totals.subtotal.toFixed(2)}`, pageWidth - 14, cursor, { align: "right" });
    cursor += 6;
  }
  if (totals.discount && totals.discount > 0) {
    doc.text(`Discount: -$${totals.discount.toFixed(2)}`, pageWidth - 14, cursor, { align: "right" });
    cursor += 6;
  }
  if (totals.tax && totals.tax > 0) {
    doc.text(`Tax: $${totals.tax.toFixed(2)}`, pageWidth - 14, cursor, { align: "right" });
    cursor += 6;
  }

  if (style.variant === "modern") {
    // Filled box on right
    const boxW = 70;
    const boxX = pageWidth - 14 - boxW;
    doc.setFillColor(pr, pg, pb);
    doc.rect(boxX, cursor, boxW, 10, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(12);
    doc.setFont("helvetica", "bold");
    doc.text(`${totalLabel}: $${totals.total.toFixed(2)}`, pageWidth - 17, cursor + 7, { align: "right" });
    doc.setTextColor(0, 0, 0);
    return cursor + 16;
  }

  if (style.variant === "classic") {
    // Bordered framed totals box
    const boxW = 80;
    const boxX = pageWidth - 14 - boxW;
    doc.setDrawColor(pr, pg, pb);
    doc.setLineWidth(0.5);
    doc.rect(boxX, cursor, boxW, 10);
    doc.setTextColor(0, 0, 0);
    doc.setFontSize(12);
    doc.setFont("helvetica", "bold");
    doc.text(`${totalLabel}: $${totals.total.toFixed(2)}`, pageWidth - 17, cursor + 7, { align: "right" });
    return cursor + 16;
  }

  // minimal — plain right-aligned total in primary color
  doc.setTextColor(pr, pg, pb);
  doc.setFontSize(13);
  doc.setFont("helvetica", "bold");
  doc.text(`${totalLabel}  $${totals.total.toFixed(2)}`, pageWidth - 14, cursor + 5, { align: "right" });
  doc.setTextColor(0, 0, 0);
  return cursor + 12;
}
