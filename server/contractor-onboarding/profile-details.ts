/**
 * Contractor onboarding — "Your details" questionnaire.
 *
 * Whatever the signed W-9 did not supply (fields.ts / capture.ts write the
 * address and phone straight onto the worker when the worker's column was
 * empty), the contractor fills in here. The form shows the values already on
 * the worker record, prefilled, so the contractor only confirms or completes
 * them. Saving writes the worker's mailing address and phone and completes the
 * `profile_details` step.
 *
 * No tax ID, date of birth, bank or ID numbers are asked for or stored here.
 * Audit rows hold which fields changed, never the values.
 */
import { sql } from "drizzle-orm";
import { db } from "../db";

export const PROFILE_DETAILS_STEP = "profile_details";
export interface ProfileDetails { address: string; address2: string | null; city: string; state: string; zip: string; phone: string }
const FIELDS = ["address", "address2", "city", "state", "zip", "phone"] as const;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const firstRow = <T>(r: any): T | undefined => (Array.isArray(r) ? r[0] : r?.rows?.[0]);

export function normalizeProfileDetails(body: unknown): { ok: true; value: ProfileDetails } | { ok: false; message: string } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "");
  const address = str(b.address), address2 = str(b.address2), city = str(b.city), rawState = str(b.state), zip = str(b.zip), rawPhone = str(b.phone);
  if (!address || !city || !rawState || !zip || !rawPhone) return { ok: false, message: "Street address, city, state, ZIP code and phone are required." };
  if ([address, address2, city].some((v) => v.length > 120 || CONTROL_RE.test(v))) return { ok: false, message: "Address lines and city must be 120 characters or fewer." };
  const state = rawState.toUpperCase();
  if (!/^[A-Z]{2}$/.test(state)) return { ok: false, message: "Enter the two-letter state code, for example CA." };
  if (!/^\d{5}(-\d{4})?$/.test(zip)) return { ok: false, message: "Enter a 5-digit ZIP code (or ZIP+4)." };
  if (!/^[+()\d\s.-]{7,25}$/.test(rawPhone)) return { ok: false, message: "Enter a phone number using digits (and + ( ) - if needed)." };
  const d = rawPhone.replace(/\D/g, "");
  const us = d.length === 11 && d.startsWith("1") ? d.slice(1) : d.length === 10 ? d : null;
  if (!us && (d.length < 10 || d.length > 15)) return { ok: false, message: "Enter a phone number with 10 to 15 digits." };
  const phone = us ? `(${us.slice(0, 3)}) ${us.slice(3, 6)}-${us.slice(6)}` : `+${d}`;
  return { ok: true, value: { address, address2: address2 || null, city, state, zip, phone } };
}

/** The worker's current values, for prefill. `missing` lists required fields that are still empty. */
export async function getProfileDetails(companyId: string, workerId: string): Promise<{ details: Partial<ProfileDetails>; missing: string[] } | null> {
  const w = firstRow<any>(await db.execute(sql`
    SELECT address, address_2, city, state, zip, phone FROM workers WHERE id = ${workerId} AND company_id = ${companyId}`));
  if (!w) return null;
  const details: Partial<ProfileDetails> = {
    address: w.address ?? "", address2: w.address_2 ?? null, city: w.city ?? "", state: w.state ?? "", zip: w.zip ?? "", phone: w.phone ?? "",
  };
  const missing = (["address", "city", "state", "zip", "phone"] as const).filter((k) => !String(details[k] ?? "").trim());
  return { details, missing };
}

export async function saveProfileDetails(args: {
  companyId: string; workerId: string; onboardingId: string | null; actorUserId: string; value: ProfileDetails;
}): Promise<{ changed: string[] }> {
  const { companyId, workerId, value } = args;
  return db.transaction(async (tx) => {
    const w = firstRow<any>(await tx.execute(sql`
      SELECT address, address_2, city, state, zip, phone FROM workers WHERE id = ${workerId} AND company_id = ${companyId} FOR UPDATE`));
    if (!w) throw new Error("worker not in company");
    const current: Record<(typeof FIELDS)[number], string | null> = { address: w.address, address2: w.address_2, city: w.city, state: w.state, zip: w.zip, phone: w.phone };
    const changed = FIELDS.filter((k) => (current[k] ?? "") !== (value[k] ?? ""));
    if (changed.length) {
      await tx.execute(sql`
        UPDATE workers SET address = ${value.address}, address_2 = ${value.address2}, city = ${value.city}, state = ${value.state}, zip = ${value.zip}, phone = ${value.phone}
         WHERE id = ${workerId} AND company_id = ${companyId}`);
    }
    if (args.onboardingId) {
      const step = firstRow<any>(await tx.execute(sql`
        UPDATE onboarding_steps SET status = 'completed', completed_at = COALESCE(completed_at, NOW()), updated_at = NOW()
         WHERE onboarding_id = ${args.onboardingId} AND company_id = ${companyId} AND step_key = ${PROFILE_DETAILS_STEP}
        RETURNING id`));
      if (step && changed.length) {
        await tx.execute(sql`
          INSERT INTO onboarding_audit_log (company_id, worker_id, onboarding_id, step_id, actor_user_id, actor_type, event_type, after_json)
          VALUES (${companyId}, ${workerId}, ${args.onboardingId}, ${step.id}, ${args.actorUserId}, 'worker', 'profile_details_saved', ${JSON.stringify({ fields: changed })})`);
      }
    }
    return { changed };
  });
}
