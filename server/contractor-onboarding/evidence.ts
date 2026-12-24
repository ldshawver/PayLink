/**
 * Contractor onboarding — alternative evidence for the two signed documents.
 *
 * The normal evidence for the agreement and the W-9 is a completed Documenso
 * request whose signed PDF is in private storage. A contractor who was added
 * manually (outside Contractor Onboarding) may already have a signed copy on
 * file. An administrator can attach that copy to the step
 * (eligibility.ts → verifyExistingSignedDocument): the file is copied into
 * encrypted private storage, the step is completed, and ONE audit row
 * (event 'existing_signed_document_verified') records — ids only — which step,
 * which private document, and which administrator.
 *
 * This module is the ONE rule both the marketplace gate (gate.ts) and ADI
 * (adi.ts) use to accept that record. It reads only ids from the audit row,
 * never step data, notes or document contents. A record counts only when it
 * names the CURRENTLY ACTIVE private document of the right kind for this
 * worker — a superseded or revoked file, a different kind, or a record without
 * a stored file never counts. The W-9 still needs the administrator's approval
 * review (reviewed_by), exactly like a Documenso W-9.
 */
import { sql } from "drizzle-orm";

type Exec = { execute: (q: any) => Promise<any> };
const rowsOf = <T>(r: any): T[] => (Array.isArray(r) ? r : r?.rows ?? []);

export const EXISTING_DOC_EVENT = "existing_signed_document_verified";
export type EvidenceStep = "contractor_agreement" | "w9";
export const EVIDENCE_STEPS: readonly EvidenceStep[] = ["contractor_agreement", "w9"] as const;
export const STEP_DOC_KIND: Record<EvidenceStep, "signed_contractor_agreement" | "signed_w9"> = {
  contractor_agreement: "signed_contractor_agreement",
  w9: "signed_w9",
};

export interface VerifiedCopyRecord { step: string; privateDocumentId: string }

/** Ids only, from the verification audit rows of one onboarding. */
export async function loadVerifiedCopyRecords(exec: Exec, onboardingId: string, companyId: string): Promise<VerifiedCopyRecord[]> {
  return rowsOf<any>(await exec.execute(sql`
    SELECT a.after_json::jsonb ->> 'step' AS step, a.after_json::jsonb ->> 'privateDocumentId' AS private_document_id
      FROM onboarding_audit_log a
     WHERE a.onboarding_id = ${onboardingId} AND a.company_id = ${companyId} AND a.event_type = ${EXISTING_DOC_EVENT}
       AND a.actor_type = 'admin' AND a.actor_user_id IS NOT NULL`))
    .map((r) => ({ step: String(r.step ?? ""), privateDocumentId: String(r.private_document_id ?? "") }));
}

/**
 * True when a verification record names, for this step, the private document
 * that is active now. `activeDocIdByKind` maps document_kind → id of the
 * ACTIVE row for this worker.
 */
export function hasVerifiedExistingDocument(stepKey: string, records: VerifiedCopyRecord[], activeDocIdByKind: Map<string, string>): boolean {
  if (stepKey !== "contractor_agreement" && stepKey !== "w9") return false;
  const active = activeDocIdByKind.get(STEP_DOC_KIND[stepKey]);
  return !!active && records.some((r) => r.step === stepKey && r.privateDocumentId === active);
}
