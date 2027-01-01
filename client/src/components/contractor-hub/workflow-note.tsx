/** Current stage, who acts next, and a direct link to the contract. Data comes from the server (`workflow`). */
import { ArrowRight, FileSignature } from "lucide-react";

export interface Workflow {
  stage: "Proposal" | "Contract" | "Invoice" | "Complete" | "Closed";
  responsible: "administrator" | "contractor" | "company_signer" | "none";
  action: string;
  contractId: string | null;
  contractStatus: string | null;
}
const WHO = { administrator: "Administrator", contractor: "Contractor", company_signer: "Company signer" } as const;

/** `viewer` shows "You" when the next step is theirs. */
export function WorkflowNote({ workflow: w, viewer, showContractLink = true }: { workflow?: Workflow | null; viewer: "administrator" | "contractor"; showContractLink?: boolean }) {
  if (!w) return null;
  const who = w.responsible === "none" ? null : w.responsible === viewer ? "You" : viewer === "contractor" ? "The company" : WHO[w.responsible];
  const mine = w.responsible === viewer;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs mt-1" data-testid="workflow-note">
      <span className="rounded bg-muted px-1.5 py-0.5 font-medium" data-testid="workflow-stage">{w.stage}</span>
      {who && <span className={mine ? "font-medium text-amber-700 dark:text-amber-300" : "text-muted-foreground"} data-testid="workflow-responsible">Next: {who}</span>}
      <span className="text-muted-foreground" data-testid="workflow-action">{w.action}</span>
      {showContractLink && w.contractId && (
        <a href={`/app/contractor-hub?section=contracts&id=${w.contractId}`} onClick={(e) => e.stopPropagation()}
          className="inline-flex items-center gap-1 text-primary underline" data-testid="link-workflow-contract">
          <FileSignature className="h-3 w-3" />Open contract<ArrowRight className="h-3 w-3" />
        </a>
      )}
    </div>
  );
}
