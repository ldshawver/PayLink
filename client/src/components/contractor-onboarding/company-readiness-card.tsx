import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { getCsrfToken, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";

type Item = { key: string; label: string; ready: boolean; detail: string; action: string | null };
type Readiness = { ready: boolean; items: Item[]; canOfferOwnership: boolean };

/** What the company still needs before contractors are onboarded automatically, and how to fix each item. */
export function CompanyReadinessCard({ companyId = null }: { companyId?: string | null } = {}) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const { data, isLoading, isError } = useQuery<Readiness>({
    queryKey: ["/api/contractor-onboarding/company-readiness", companyId],
    queryFn: async () => {
      const qs = companyId ? `?companyId=${encodeURIComponent(companyId)}` : "";
      const res = await fetch(`/api/contractor-onboarding/company-readiness${qs}`, { credentials: "include", cache: "no-store" });
      if (!res.ok) throw new Error(`${res.status}`);
      return res.json();
    },
  });
  const offer = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/company-ownership/offer", {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json", "x-csrf-token": getCsrfToken() ?? "" },
        body: JSON.stringify({ email, currentPassword: password, ...(companyId ? { companyId } : {}) }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Could not send the link.");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-onboarding/company-readiness"] });
      toast({ title: "Ownership link sent", description: "They become an owner only after they open it and confirm with their password." });
      setOpen(false);
    },
    onError: (e: Error) => toast({ title: "Not sent", description: e.message, variant: "destructive" }),
  });
  if (isLoading) return null;
  if (isError || !data) return <p role="alert" className="text-sm text-destructive">Could not check what this company still needs. Reload the page to try again.</p>;

  return (
    <Card data-testid="card-company-readiness">
      <CardHeader>
        <CardTitle className="text-base">Company setup</CardTitle>
        <CardDescription>{data.ready ? "Everything is ready. New contractors are onboarded automatically." : "Complete these so new contractors are onboarded automatically."}</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {data.items.map((i) => (
            <li key={i.key} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0" data-testid={`readiness-${i.key}`} data-ready={i.ready}>
              {i.ready ? <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0 text-green-600" aria-hidden /> : <AlertCircle className="h-4 w-4 mt-0.5 shrink-0 text-amber-600" aria-hidden />}
              <div className="min-w-0 flex-1 text-sm">
                <p className="font-medium">{i.label} <span className="font-normal text-muted-foreground">{i.ready ? "Ready" : "Action needed"}</span></p>
                <p className="text-muted-foreground break-words">{i.detail}</p>
                {i.action && <p className="break-words">{i.action}</p>}
              </div>
              {i.key === "owner" && data.canOfferOwnership && (
                <Button size="sm" variant="outline" onClick={() => { setEmail(""); setPassword(""); setOpen(true); }} data-testid="button-offer-ownership">{i.ready ? "Add an owner" : "Send ownership link"}</Button>
              )}
            </li>
          ))}
        </ul>
      </CardContent>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Send ownership link</DialogTitle>
            <DialogDescription>The owner decides who can sign agreements for this company. They must open the link and confirm with their own password. Ownership applies to this company only.</DialogDescription>
          </DialogHeader>
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (!offer.isPending) offer.mutate(); }}>
            <div className="space-y-1.5">
              <Label htmlFor="owner-email">Owner's email</Label>
              <Input id="owner-email" type="email" required value={email} autoComplete="off" onChange={(e) => setEmail(e.target.value)} data-testid="input-owner-email" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="owner-password">Your sign-in password or PIN</Label>
              <Input id="owner-password" type="password" required value={password} autoComplete="off" onChange={(e) => setPassword(e.target.value)} data-testid="input-owner-confirm-password" />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={offer.isPending || !email.includes("@") || !password} data-testid="button-send-ownership">{offer.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Send link</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
