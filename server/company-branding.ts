/**
 * Company logo / icon storage and rendering helpers.
 *
 * Company branding images are stored per company under
 *   <uploads>/company-branding/<companyId>/<kind>-<random>.<png|jpg>
 * and the companies.logo_url / icon_url column is written in the SAME request
 * that stores the file. The old flow (generic POST /api/upload, then a separate
 * PATCH) left the file unreferenced until the PATCH landed, so the
 * GET /uploads handler answered 404 and the settings preview showed a broken
 * image — and in the Add Company dialog the file was never referenced at all.
 *
 * Only PNG and JPEG are accepted (checked by magic bytes, not the file name)
 * because those are the formats pdf-lib can embed on checks, paystubs and
 * other generated PDFs. An SVG/WebP/HEIC logo would show on screen but
 * silently fall back to text on every printed document.
 *
 * Pure module: no Express, no DB, so it is unit-testable.
 */
import fs from "fs";
import path from "path";
import crypto from "crypto";

export const COMPANY_BRANDING_MAX_BYTES = 5 * 1024 * 1024;
export const COMPANY_BRANDING_DIR = "company-branding";

export const COMPANY_BRANDING_KINDS = {
  logo: "logoUrl",
  icon: "iconUrl",
} as const;
export type CompanyBrandingKind = keyof typeof COMPANY_BRANDING_KINDS;

export function parseBrandingKind(raw: unknown): CompanyBrandingKind | null {
  return raw === "logo" || raw === "icon" ? raw : null;
}

export type BrandingImageType = "png" | "jpg";

/** Identify PNG / JPEG by magic bytes. Anything else → null. */
export function sniffBrandingImageType(buf: Buffer | Uint8Array | null | undefined): BrandingImageType | null {
  if (!buf || buf.length < 8) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
      buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return "png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  return null;
}

export const BRANDING_FORMAT_MESSAGE =
  "Use a PNG or JPG image under 5 MB. Those are the formats that print on checks, paystubs and forms.";

/** Company ids are generated UUIDs; refuse anything that could escape a path segment. */
export function isSafeCompanyIdSegment(companyId: unknown): companyId is string {
  return typeof companyId === "string" && /^[A-Za-z0-9-]{1,64}$/.test(companyId);
}

/** Public URL prefix that every new branding file for this company lives under. */
export function companyBrandingUrlPrefix(companyId: string): string {
  return `/uploads/${COMPANY_BRANDING_DIR}/${companyId}/`;
}

/**
 * Write the image into the company's own branding folder and return its
 * /uploads URL. The name is random so a replaced logo gets a new URL (no stale
 * browser cache) and nothing guessable is exposed.
 */
export async function storeCompanyBrandingImage(
  uploadsRoot: string,
  companyId: string,
  kind: CompanyBrandingKind,
  bytes: Buffer,
): Promise<{ url: string; absPath: string; type: BrandingImageType }> {
  if (!isSafeCompanyIdSegment(companyId)) throw new Error("Invalid company id");
  const type = sniffBrandingImageType(bytes);
  if (!type) throw new Error(BRANDING_FORMAT_MESSAGE);
  const dir = path.join(path.resolve(uploadsRoot), COMPANY_BRANDING_DIR, companyId);
  await fs.promises.mkdir(dir, { recursive: true });
  const name = `${kind}-${Date.now()}-${crypto.randomBytes(6).toString("hex")}.${type}`;
  const absPath = path.join(dir, name);
  await fs.promises.writeFile(absPath, bytes, { flag: "wx" });
  return { url: `${companyBrandingUrlPrefix(companyId)}${name}`, absPath, type };
}

/** Strip scheme+host and query string: "https://x/uploads/a.png?v=2" → "/uploads/a.png". */
function localUploadsPath(value: string): string | null {
  const noQuery = value.split("?")[0].split("#")[0];
  const p = noQuery.replace(/^https?:\/\/[^/]+/i, "");
  if (p.startsWith("/uploads/")) return p;
  if (p.startsWith("uploads/")) return `/${p}`;
  return null;
}

/**
 * Write-time guard for companies.logo_url / icon_url (tenant isolation).
 *
 * A logo path is read straight off disk by the PDF renderers, so a value that
 * points at another company's stored file would copy that file into this
 * company's checks and paystubs. Allowed values:
 *   - empty / null (remove)
 *   - the value already stored on this company (form echo, legacy uploads)
 *   - a file inside this company's own branding folder
 *   - an http(s) URL that does not point into /uploads (fetched through the
 *     SSRF-safe remote fetcher, never read from disk)
 */
export function isAllowedCompanyBrandingValue(
  value: unknown,
  companyId: string,
  storedValue: string | null | undefined,
): boolean {
  if (value === null || value === undefined || value === "") return true;
  if (typeof value !== "string") return false;
  if (storedValue && value === storedValue) return true;
  const local = localUploadsPath(value);
  if (local) {
    if (!isSafeCompanyIdSegment(companyId)) return false;
    const rest = local.slice(companyBrandingUrlPrefix(companyId).length);
    return local.startsWith(companyBrandingUrlPrefix(companyId)) &&
      /^[A-Za-z0-9._-]+$/.test(rest) && !rest.startsWith(".");
  }
  return /^https:\/\/[^\s]+$/i.test(value);
}

/**
 * Read a stored company logo from local uploads. Returns null for remote URLs,
 * traversal attempts, missing files, or a non PNG/JPEG file — callers then
 * fall back to text, exactly as before.
 */
export async function readLocalCompanyImage(
  uploadsRoot: string,
  value: string | null | undefined,
): Promise<{ bytes: Buffer; type: BrandingImageType } | null> {
  if (!value) return null;
  const local = localUploadsPath(value);
  if (!local) return null;
  let rel: string;
  try { rel = decodeURIComponent(local.slice("/uploads/".length)); } catch { return null; }
  if (!rel || /[\0\\]/.test(rel) || rel.split("/").some((s) => s === "" || s === "." || s === "..")) return null;
  try {
    const root = fs.realpathSync(path.resolve(uploadsRoot));
    const abs = fs.realpathSync(path.join(root, rel));
    if (!abs.startsWith(root + path.sep)) return null;
    const stat = await fs.promises.stat(abs);
    if (!stat.isFile() || stat.size > COMPANY_BRANDING_MAX_BYTES * 2) return null;
    const bytes = await fs.promises.readFile(abs);
    const type = sniffBrandingImageType(bytes);
    return type ? { bytes, type } : null;
  } catch {
    return null;
  }
}

/**
 * The image printed on checks: the company ICON (companies.icon_url, roughly
 * square, fits the check's small brand box), falling back to the LOGO
 * (companies.logo_url) only when no icon is set. Accepts a raw companies row
 * (snake_case) or a normalized object (camelCase). Checks only — invoices,
 * proposals and pay stubs keep using the logo.
 */
export function checkBrandImageUrl(
  company: { iconUrl?: unknown; icon_url?: unknown; logoUrl?: unknown; logo_url?: unknown } | null | undefined,
): string {
  const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  if (!company) return "";
  return s(company.iconUrl) || s(company.icon_url) || s(company.logoUrl) || s(company.logo_url);
}

/** Scale an image to fit inside a box without distortion, centred in the box. */
export function fitImageInBox(
  imgW: number, imgH: number,
  box: { x: number; y: number; width: number; height: number },
): { x: number; y: number; width: number; height: number } {
  if (!(imgW > 0) || !(imgH > 0)) return { ...box };
  const scale = Math.min(box.width / imgW, box.height / imgH);
  const width = imgW * scale;
  const height = imgH * scale;
  return { x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2, width, height };
}
