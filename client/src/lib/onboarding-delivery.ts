/** What starting a contractor's onboarding sent by itself (server/contractor-onboarding/deliver.ts). */
export type DeliveryItem = { outcome: "sent" | "already_sent" | "in_progress" | "not_needed" } | { outcome: "not_sent"; code: string; message: string };
export interface OnboardingDelivery { invite: DeliveryItem; documents: { w9: DeliveryItem; contractor_agreement: DeliveryItem } }

/** One sentence for what went out and one for what did not (with why). */
export function describeDelivery(d: OnboardingDelivery | null | undefined): { ok: boolean; text: string } {
  if (!d) return { ok: true, text: "" };
  const items: [string, DeliveryItem][] = [["Invitation", d.invite], ["W-9", d.documents.w9], ["Agreement", d.documents.contractor_agreement]];
  const out = items.filter(([, i]) => i.outcome === "sent" || i.outcome === "already_sent").map(([n]) => n);
  const failed = items.flatMap(([n, i]) => (i.outcome === "not_sent" ? [{ n, message: i.message }] : []));
  const parts: string[] = [];
  if (out.length) parts.push(`Sent: ${out.join(", ")}.`);
  if (failed.length) parts.push(`Not sent: ${failed.map((f) => f.n).join(", ")}. ${failed[0].message} Retry from Contractor onboarding.`);
  return { ok: failed.length === 0, text: parts.join(" ") };
}
