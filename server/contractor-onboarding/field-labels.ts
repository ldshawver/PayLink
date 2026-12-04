/**
 * Contractor onboarding — `paylink.*` field labels on Documenso templates.
 *
 * Templates stay configured in Documenso; PayLink only relies on a naming
 * convention for field LABELS, so nothing is hard-coded to a field id:
 *
 *   Prefilled by PayLink when the document is created (read-only for signers
 *   is set on the template):
 *     paylink.requester            W-9 "Requester's name and address" box
 *                                  (company name, street, city/state/ZIP)
 *     paylink.company_name         company legal name (or name)
 *     paylink.company_address      company street, city, state ZIP
 *     paylink.contractor_name      contractor first + last name
 *     paylink.contractor_email     contractor email
 *     paylink.contractor_phone     contractor phone
 *     paylink.employee_number      PayLink employee number
 *     paylink.company_email        company email (notice address)
 *     paylink.company_rep_name     the administrator who signs for the company
 *     paylink.company_rep_email    …and their email
 *     paylink.effective_date       date the document is sent (MM/DD/YYYY, Pacific)
 *
 *   Captured from the COMPLETED document into the employee record:
 *     paylink.legal_name, paylink.business_name, paylink.tax_classification,
 *     paylink.address, paylink.address2, paylink.city, paylink.state,
 *     paylink.zip, paylink.phone
 *
 * Tax identifiers are never prefilled or captured: any label that mentions a
 * TIN / SSN / EIN is ignored outright, and the TIN stays only inside the
 * encrypted signed W-9 PDF.
 */
export const PREFILL_KEYS = [
  "requester", "company_name", "company_address", "company_email", "company_rep_name", "company_rep_email",
  "contractor_name", "contractor_email", "contractor_phone", "employee_number", "effective_date",
] as const;
export type PrefillKey = typeof PREFILL_KEYS[number];

export const CAPTURE_KEYS = [
  "legal_name", "business_name", "tax_classification", "address", "address2", "city", "state", "zip", "phone",
] as const;
export type CaptureKey = typeof CAPTURE_KEYS[number];

const TAX_ID_RE = /(^|[^a-z])(tin|ssn|ein|itin|taxpayer[_ ]?id|tax[_ ]?id|social[_ ]?security|employer[_ ]?identification)([^a-z]|$)/i;
export const isTaxIdLabel = (label: string) => TAX_ID_RE.test(label);

/** `paylink.foo` → `foo` when foo is a known key of the given set; anything else → null. */
export function keyOfLabel<K extends string>(label: string, keys: readonly K[]): K | null {
  if (isTaxIdLabel(label)) return null;
  const m = /^paylink\.([a-z0-9_]+)$/i.exec(label.trim());
  if (!m) return null;
  const k = m[1].toLowerCase() as K;
  return keys.includes(k) ? k : null;
}

export interface CompanyForPrefill { name: string | null; legalName: string | null; address: string | null; city: string | null; state: string | null; zip: string | null; email?: string | null }
export interface PrefillExtras { repName?: string | null; repEmail?: string | null; now?: Date }

/** MM/DD/YYYY in Pacific time (the agreement's governing time zone). */
export function pacificDate(d: Date): string {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${g("month")}/${g("day")}/${g("year")}`;
}
export interface WorkerForPrefill { firstName: string | null; lastName: string | null; email: string | null; phone: string | null; employeeNumber: string | null }

const clean = (v: unknown) => String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();

export function companyDisplayName(c: CompanyForPrefill): string {
  return clean(c.legalName) || clean(c.name);
}
export function companyAddressLine(c: CompanyForPrefill): string {
  const cityLine = [clean(c.city), [clean(c.state), clean(c.zip)].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return [clean(c.address), cityLine].filter(Boolean).join(", ");
}

/** Values PayLink may put into a document, by key. Empty values are omitted. */
export function prefillValues(company: CompanyForPrefill, worker: WorkerForPrefill, extras: PrefillExtras = {}): Partial<Record<PrefillKey, string>> {
  const name = companyDisplayName(company);
  const addr = companyAddressLine(company);
  const out: Partial<Record<PrefillKey, string>> = {
    requester: [name, addr].filter(Boolean).join("\n"),
    company_name: name,
    company_address: addr,
    contractor_name: [clean(worker.firstName), clean(worker.lastName)].filter(Boolean).join(" "),
    contractor_email: clean(worker.email),
    contractor_phone: clean(worker.phone),
    employee_number: clean(worker.employeeNumber),
    company_email: clean(company.email),
    company_rep_name: clean(extras.repName),
    company_rep_email: clean(extras.repEmail),
    effective_date: pacificDate(extras.now ?? new Date()),
  };
  for (const k of Object.keys(out) as PrefillKey[]) if (!out[k]) delete out[k];
  return out;
}

/** Documenso prefill accepts text-like types only for free values. */
const PREFILLABLE_TYPES = new Set(["text", "number"]);

export function buildPrefillFields(
  templateFields: Array<{ id: string; type: string; label: string }>,
  values: Partial<Record<PrefillKey, string>>,
): Array<{ id: string; type: string; value: string; label: string }> {
  const out: Array<{ id: string; type: string; value: string; label: string }> = [];
  for (const f of templateFields) {
    const key = keyOfLabel(f.label, PREFILL_KEYS);
    const type = f.type.toLowerCase();
    if (!key || !values[key] || !PREFILLABLE_TYPES.has(type)) continue;
    if (type === "number" && !/^\d+$/.test(values[key]!)) continue;
    out.push({ id: f.id, type, value: values[key]!, label: f.label });
  }
  return out;
}
