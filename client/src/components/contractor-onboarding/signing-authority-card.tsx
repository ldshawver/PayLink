import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { getCsrfToken, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2 } from "lucide-react";

type Authority = {
  id: string; userId: string; name: string; email: string | null; grantedBy: string | null; grantedAt: string; grantReason: string;
  revokedBy: string | null; revokedAt: string | null; revokeReason: string | null; effective: boolean;
};
type Overview = { canManage: boolean; authorities: Authority[]; candidates: Array<{ userId: string; name: string; email: string }> };
const BY_EMAIL = "by-email";
const when = (iso: string) => new Date(iso).toLocaleString();

/** Who may sign contractor agreements for the company. Only a company owner can change it. */
export function SigningAuthorityCard({ companyId = null }: { companyId?: string | null } = {}) {
  const { toast } = useToast();
  const qs = companyId ? `?companyId=${encodeURIComponent(companyId)}` : "";
  const [dialog, setDialog] = useState<null | { revoke: Authority | null }>(null);
  const [person, setPerson] = useState("");
  const [email, setEmail] = useState("");
  const [reason, setReason] = useState("");
  const [password, setPassword] = useState("");
  const open = (revoke: Authority | null) => { setPerson(""); setEmail(""); setReason(""); setPassword(""); setDialog({ revoke }); };

  const { data } = useQuery<Overview>({
    queryKey: ["/api/contractor-onboarding/signing-authority", companyId],
    queryFn: async () => {
      const res = await fetch(`/api/contractor-onboarding/signing-authority${qs}`, { credentials: "include", cache: "no-store" });
      if (!res.ok) throw new Error(`${res.status}`);
      return res.json();
    },
  });
  const revoke = dialog?.revoke ?? null;
  const save = useMutation({
    mutationFn: async () => {
      const path = revoke ? `/${encodeURIComponent(revoke.id)}/revoke` : "";
      const res = await fetch(`/api/contractor-onboarding/signing-authority${path}${qs}`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json", "x-csrf-token": getCsrfToken() ?? "" },
        body: JSON.stringify({ reason, currentPassword: password, ...(revoke ? {} : person === BY_EMAIL ? { email } : { userId: person }) }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Could not save.");
      return body as { awaitingSignature?: number };
    },
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-onboarding/signing-authority"] });
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-onboarding/esign-readiness"] });
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-onboarding/company-readiness"] });
      toast(revoke
        ? { title: "Signing authority revoked", description: r.awaitingSignature ? `${r.awaitingSignature} unfinished agreement(s) name this person. If they sign from now on, the agreement is refused.` : undefined }
        : { title: "Signing authority given" });
      setDialog(null);
    },
    onError: (e: Error) => toast({ title: "Not saved", description: e.message, variant: "destructive" }),
  });
  if (!data) return null;
  const active = data.authorities.filter((a) => !a.revokedAt), past = data.authorities.filter((a) => a.revokedAt);
  const ready = reason.trim().length >= 5 && !!password && (!!revoke || (person === BY_EMAIL ? email.includes("@") : !!person));

  return (
    <Card data-testid="card-signing-authority">
      <CardHeader>
        <CardTitle className="text-base">Who can sign for the company</CardTitle>
        <CardDescription>Only people listed here can sign contractor agreements for this company. An administrator or platform role is not enough. Only a company owner can change this list.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {active.length === 0 && <p className="text-sm text-muted-foreground" data-testid="text-no-signers">No one can sign yet, so agreements cannot be sent.</p>}
        {active.map((a) => (
          <div key={a.id} className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 first:border-t-0 first:pt-0" data-testid={`row-signer-${a.id}`}>
            <div className="min-w-0 text-sm">
              <div className="flex flex-wrap items-center gap-2 font-medium">{a.name}{!a.effective && <Badge variant="destructive">Cannot sign</Badge>}</div>
              <div className="text-muted-foreground break-words">{a.email ?? "No email address"}</div>
              <div className="text-muted-foreground">Given by {a.grantedBy} on {when(a.grantedAt)}: {a.grantReason}</div>
              {!a.effective && <div className="text-destructive">This person no longer has an active company role, account or email address.</div>}
            </div>
            {data.canManage && <Button variant="outline" size="sm" onClick={() => open(a)} data-testid={`button-revoke-signer-${a.id}`}>Revoke</Button>}
          </div>
        ))}
        {data.canManage
          ? <Button onClick={() => open(null)} data-testid="button-assign-signer">Give signing authority</Button>
          : <p className="text-sm text-muted-foreground" data-testid="text-owner-only">Ask a company owner to change this.</p>}
        {past.length > 0 && (
          <details className="text-sm" data-testid="details-signer-history">
            <summary className="cursor-pointer font-medium">History ({past.length})</summary>
            <ul className="mt-2 space-y-2">
              {past.map((a) => (
                <li key={a.id} className="text-muted-foreground">
                  <span className="font-medium text-foreground">{a.name}</span>: given by {a.grantedBy} on {when(a.grantedAt)} ({a.grantReason}); revoked by {a.revokedBy} on {when(a.revokedAt!)} ({a.revokeReason})
                </li>
              ))}
            </ul>
          </details>
        )}
      </CardContent>
      <Dialog open={!!dialog} onOpenChange={(o) => { if (!o) setDialog(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{revoke ? `Revoke signing authority from ${revoke.name}?` : "Give signing authority"}</DialogTitle>
            <DialogDescription>{revoke ? "They can no longer sign contractor agreements for this company. The record is kept in the history." : "This person will be able to sign contractor agreements that bind this company."}</DialogDescription>
          </DialogHeader>
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (ready && !save.isPending) save.mutate(); }}>
            {!revoke && (
              <div className="space-y-1.5">
                <Label htmlFor="signer-person">Person</Label>
                <Select value={person} onValueChange={setPerson}>
                  <SelectTrigger id="signer-person" data-testid="select-signer"><SelectValue placeholder="Choose a person" /></SelectTrigger>
                  <SelectContent>
                    {data.candidates.map((c) => <SelectItem key={c.userId} value={c.userId}>{c.name} ({c.email})</SelectItem>)}
                    <SelectItem value={BY_EMAIL}>A platform administrator, by email</SelectItem>
                  </SelectContent>
                </Select>
                {person === BY_EMAIL && <Input type="email" aria-label="Email address" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" data-testid="input-signer-email" />}
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="signer-reason">Reason</Label>
              <Input id="signer-reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} data-testid="input-signer-reason" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="signer-password">Your sign-in password or PIN</Label>
              <p className="text-xs text-muted-foreground">If you sign in with your worker number and PIN, enter your PIN.</p>
              <Input id="signer-password" type="password" value={password} autoComplete="off" onChange={(e) => setPassword(e.target.value)} data-testid="input-signer-password" />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialog(null)}>Cancel</Button>
              <Button type="submit" variant={revoke ? "destructive" : "default"} disabled={!ready || save.isPending} data-testid="button-save-signer">
                {save.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}{revoke ? "Revoke" : "Give authority"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
