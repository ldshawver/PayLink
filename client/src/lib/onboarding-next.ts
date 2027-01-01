/** Who acts next on a contractor's onboarding, and what they do. Pure: derived from the stored checklist. */
export type NextStep = { who: "Administrator" | "Contractor" | "Company signer" | "No one"; action: string };
type Row = { status: string; steps: { key: string; status: string }[] };
type Docs = Partial<Record<"contractor_agreement" | "w9", { state: string }>>;
const DONE = ["submitted", "completed"];

export function onboardingNext(row: Row, docs: Docs = {}): NextStep {
  if (row.status === "verified") return { who: "No one", action: "Onboarding is complete." };
  const done = (k: string) => { const s = row.steps.find((x) => x.key === k); return !s || DONE.includes(s.status); };
  const LABEL = { contractor_agreement: "agreement", w9: "W-9" } as const;
  const state = (k: keyof typeof LABEL) => (done(k) ? "completed" : docs[k]?.state ?? "not_sent");
  const kinds = ["contractor_agreement", "w9"] as const;
  // What only the administrator can fix comes first: the contractor cannot move without it.
  if (!done("account_setup") && ["invite_pending", "invite_failed"].includes(row.status))
    return { who: "Administrator", action: row.status === "invite_failed" ? "Send the account invitation again." : "Send the account invitation." };
  const unsent = kinds.filter((k) => ["not_sent", "failed"].includes(state(k)));
  if (unsent.length) return { who: "Administrator", action: `${unsent.some((k) => state(k) === "failed") ? "Send again" : "Send"}: ${unsent.map((k) => LABEL[k]).join(" and ")}.` };
  const todo = [
    !done("account_setup") && "set up their account",
    ...kinds.map((k) => ["awaiting_contractor_signature", "distributed"].includes(state(k)) && `sign the ${LABEL[k]}`),
    !done("government_id") && "upload their ID",
    !done("emergency_contact") && "add an emergency contact",
  ].filter(Boolean) as string[];
  if (state("contractor_agreement") === "awaiting_company_signature")
    return { who: "Company signer", action: `Sign the agreement.${todo.length ? ` The contractor still has to ${todo.join(", ")}.` : ""}` };
  if (todo.length) return { who: "Contractor", action: `Still has to ${todo.join(", ")}.` };
  if (kinds.some((k) => state(k) !== "completed")) return { who: "No one", action: "Signatures are being verified." };
  return { who: "Administrator", action: "Review and approve." };
}
