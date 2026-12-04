import { useMutation, useQuery } from "@tanstack/react-query";
import { getCsrfToken, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

type Capture = { id: string; kind: "w9" | "contractor_agreement"; key: string; label: string; value: string | null; current: string | null; outcome: string };

const OUTCOME_TEXT: Record<string, string> = {
  applied: "Added to record", matched: "Matches record", recorded: "Recorded", conflict: "Differs from record",
  accepted: "Record updated", rejected: "Record kept",
};

/**
 * Values the contractor entered on the signed W-9 / agreement (read from
 * Documenso's structured fields — never a TIN). Conflicts wait for a person:
 * use the document's value, or keep the employee record as it is.
 */
export function CapturedValues({ onboardingId, canResolve }: { onboardingId: string; canResolve: boolean }) {
  const { toast } = useToast();
  const key = `/api/contractor-onboarding/${onboardingId}/captures`;
  const { data = [] } = useQuery<Capture[]>({ queryKey: [key], staleTime: 0, select: (d: any) => (Array.isArray(d) ? d : []) });
  const resolve = useMutation({
    mutationFn: async ({ id, decision }: { id: string; decision: "accept" | "reject" }) => {
      const res = await fetch(`/api/contractor-onboarding/captures/${encodeURIComponent(id)}/resolve`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json", "x-csrf-token": getCsrfToken() ?? "" },
        body: JSON.stringify({ decision }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Could not save the decision.");
      return body;
    },
    onSuccess: () => {
      for (const k of [key, `/api/contractor-onboarding/${onboardingId}/assessment`, "/api/contractor-onboarding/review-queue"]) queryClient.invalidateQueries({ queryKey: [k] });
    },
    onError: (e: Error) => toast({ title: "Not saved", description: e.message, variant: "destructive" }),
  });
  if (!data.length) return null;
  return (
    <div className="space-y-2 border-t pt-3" data-testid="panel-captured-values">
      <div className="text-sm font-medium">Values from signed documents</div>
      <ul className="space-y-2">
        {data.map((c) => (
          <li key={c.id} className="text-sm" data-testid={`capture-${c.key}`}>
            <div className="flex items-center gap-2">
              <span className="font-medium">{c.label}</span>
              <span className="text-xs text-muted-foreground">({c.kind === "w9" ? "W-9" : "Agreement"})</span>
              <Badge variant={c.outcome === "conflict" ? "destructive" : "secondary"}>{OUTCOME_TEXT[c.outcome] ?? c.outcome}</Badge>
            </div>
            <div className="text-xs">Document: {c.value ?? "—"}</div>
            {c.outcome === "conflict" && <div className="text-xs text-muted-foreground">Employee record: {c.current ?? "—"}</div>}
            {c.outcome === "conflict" && canResolve && (
              <div className="flex gap-2 mt-1">
                <Button size="sm" variant="outline" disabled={resolve.isPending} onClick={() => resolve.mutate({ id: c.id, decision: "accept" })} data-testid={`button-accept-${c.key}`}>
                  {c.key === "legal_name" ? "Mark reviewed" : "Use document value"}
                </Button>
                <Button size="sm" variant="ghost" disabled={resolve.isPending} onClick={() => resolve.mutate({ id: c.id, decision: "reject" })} data-testid={`button-reject-${c.key}`}>
                  Keep record
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
