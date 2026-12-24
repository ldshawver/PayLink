import { useEffect, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { getCsrfToken, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { AlertTriangle, Loader2 } from "lucide-react";

type Kind = "contractor_agreement" | "w9";
type Mapping = {
  kind: Kind; label: string; templateId: string | null; templateRecipientId: string | null;
  countersignerRecipientId?: string | null;
  enabled: boolean; approvedAt: string | null;
};
type Settings = { server: { tablesReady: boolean; sendingEnabled: boolean; documensoConfigured: boolean }; templates: Mapping[] };

/**
 * Per-company Documenso template mapping for the agreement and the W-9.
 * Enabling a template records this administrator's approval of it.
 */
export function EsignTemplatesCard({ companyId = null }: { companyId?: string | null } = {}) {
  const qs = companyId ? `?companyId=${encodeURIComponent(companyId)}` : "";
  const { data, isLoading } = useQuery<Settings>({
    queryKey: ["/api/contractor-onboarding/esign-templates", companyId],
    queryFn: async () => {
      const res = await fetch(`/api/contractor-onboarding/esign-templates${qs}`, { credentials: "include", cache: "no-store" });
      if (!res.ok) throw new Error(`${res.status}`);
      return res.json();
    },
  });
  const serverReady = !!data && data.server.tablesReady && data.server.sendingEnabled && data.server.documensoConfigured;
  // Live check (templates in Documenso, signing order, who signs for the company). Codes and fixed text only.
  const { data: readiness } = useQuery<{ ready: boolean; documents: Record<Kind, { ready: boolean; code: string | null; message: string | null }> }>({
    queryKey: ["/api/contractor-onboarding/esign-readiness", companyId],
    enabled: serverReady,
    queryFn: async () => {
      const res = await fetch(`/api/contractor-onboarding/esign-readiness${qs}`, { credentials: "include", cache: "no-store" });
      if (!res.ok) throw new Error(`${res.status}`);
      return res.json();
    },
  });
  if (isLoading || !data) return null;
  const s = data.server;
  const blockers = [
    !s.tablesReady && "Database migration 0042 has not been applied.",
    !s.documensoConfigured && "Documenso is not configured on this server.",
    !s.sendingEnabled && "Sending is turned off on this server (CONTRACTOR_ONBOARDING_ESIGN_ENABLED).",
  ].filter(Boolean) as string[];
  return (
    <Card data-testid="card-esign-templates">
      <CardHeader>
        <CardTitle className="text-base">Documents to sign</CardTitle>
        <CardDescription>Documenso templates used for each contractor. Turning a template on records your approval of it.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {blockers.length > 0 && (
          <div className="rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/30 p-3 text-sm" data-testid="text-esign-blockers">
            <div className="flex items-center gap-2 font-medium"><AlertTriangle className="h-4 w-4" />Documents cannot be sent yet</div>
            <ul className="mt-1 list-disc pl-6">{blockers.map((b) => <li key={b}>{b}</li>)}</ul>
          </div>
        )}
        {serverReady && readiness && (
          readiness.ready ? (
            <p className="text-sm text-emerald-700 dark:text-emerald-400" data-testid="text-esign-ready">
              Both documents are ready to send: templates checked in Documenso, and an authorized signer can sign the agreement for this company.
            </p>
          ) : (
            <div className="rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/30 p-3 text-sm" data-testid="text-esign-not-ready">
              <div className="flex items-center gap-2 font-medium"><AlertTriangle className="h-4 w-4" />Full onboarding is blocked until this is fixed</div>
              <ul className="mt-1 list-disc pl-6">
                {(Object.keys(readiness.documents) as Kind[]).filter((k) => !readiness.documents[k].ready).map((k) => (
                  <li key={k}>{k === "w9" ? "W-9" : "Agreement"}: {readiness.documents[k].message}</li>
                ))}
              </ul>
            </div>
          )
        )}
        {data.templates.map((m) => <TemplateRow key={m.kind} mapping={m} disabled={!s.tablesReady} qs={qs} />)}
      </CardContent>
    </Card>
  );
}

function TemplateRow({ mapping, disabled, qs }: { mapping: Mapping; disabled: boolean; qs: string }) {
  const { toast } = useToast();
  const [templateId, setTemplateId] = useState(mapping.templateId ?? "");
  const [recipientId, setRecipientId] = useState(mapping.templateRecipientId ?? "");
  const [enabled, setEnabled] = useState(mapping.enabled);
  const isAgreement = mapping.kind === "contractor_agreement";
  const [csRecipientId, setCsRecipientId] = useState(mapping.countersignerRecipientId ?? "");
  useEffect(() => {
    setTemplateId(mapping.templateId ?? ""); setRecipientId(mapping.templateRecipientId ?? ""); setEnabled(mapping.enabled);
    setCsRecipientId(mapping.countersignerRecipientId ?? "");
  }, [mapping]);
  const save = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/contractor-onboarding/esign-templates/${mapping.kind}${qs}`, {
        method: "PUT", credentials: "include",
        headers: { "Content-Type": "application/json", "x-csrf-token": getCsrfToken() ?? "" },
        body: JSON.stringify({
          templateId, templateRecipientId: recipientId || null, enabled,
          ...(isAgreement ? { countersignerRecipientId: csRecipientId.trim() || null } : {}),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Could not save.");
      return body;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-onboarding/esign-templates"] });
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-onboarding/esign-readiness"] });
      toast({ title: `${mapping.label} saved`, description: enabled ? "Template approved and turned on." : "Template saved and turned off." });
    },
    onError: (e: Error) => toast({ title: "Not saved", description: e.message, variant: "destructive" }),
  });
  const id = mapping.kind;
  return (
    <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto_auto] sm:items-end border-t pt-4 first:border-t-0 first:pt-0" data-testid={`row-esign-${id}`}>
      <div className="sm:col-span-4 flex items-center gap-2 text-sm font-medium">
        {mapping.label}
        <Badge variant={mapping.enabled ? "default" : "secondary"}>{mapping.enabled ? "On" : "Off"}</Badge>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`tpl-${id}`}>Documenso template ID</Label>
        <Input id={`tpl-${id}`} value={templateId} maxLength={64} autoComplete="off" disabled={disabled}
          onChange={(e) => setTemplateId(e.target.value)} data-testid={`input-template-${id}`} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`rcp-${id}`}>{isAgreement ? "Contractor signer ID" : "Template signer ID (optional)"}</Label>
        <Input id={`rcp-${id}`} value={recipientId} maxLength={64} autoComplete="off" disabled={disabled}
          onChange={(e) => setRecipientId(e.target.value)} data-testid={`input-template-recipient-${id}`} />
      </div>
      <div className="flex items-center gap-2 pb-2">
        <Switch id={`on-${id}`} checked={enabled} onCheckedChange={setEnabled} disabled={disabled} data-testid={`switch-template-${id}`} />
        <Label htmlFor={`on-${id}`}>On</Label>
      </div>
      <Button onClick={() => save.mutate()} disabled={disabled || save.isPending || !templateId.trim()} data-testid={`button-save-template-${id}`}>
        {save.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Save
      </Button>
      {isAgreement && (
        <>
          <div className="space-y-1.5">
            <Label htmlFor={`cs-rcp-${id}`}>Company signer ID (signs first)</Label>
            <Input id={`cs-rcp-${id}`} value={csRecipientId} maxLength={64} autoComplete="off" disabled={disabled}
              onChange={(e) => setCsRecipientId(e.target.value)} data-testid={`input-countersigner-recipient-${id}`} />
          </div>
          <p className="sm:col-span-4 text-xs text-muted-foreground">
            The administrator who creates each onboarding signs first. In Documenso, turn on signing order for this template
            with the company signer first. Leave the company signer ID
            empty to send the agreement to the contractor only. Fields labelled <code>paylink.company_name</code>,
            <code> paylink.company_address</code> and <code>paylink.contractor_name</code> are filled in automatically.
          </p>
        </>
      )}
      {!isAgreement && (
        <p className="sm:col-span-4 text-xs text-muted-foreground">
          Label the W-9 requester box <code>paylink.requester</code> in Documenso and PayLink fills in the company name and address.
        </p>
      )}
    </div>
  );
}
