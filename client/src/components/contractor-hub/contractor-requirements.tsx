/**
 * Contractor eligibility UI.
 *
 * MyContractorRequirementsCard — the contractor's own view: which mandatory
 * items are outstanding, with a direct link to finish each one. Renders nothing
 * when nothing is outstanding (the restriction disappears on its own).
 *
 * ContractorAccessPanel — the administrator's view for one contractor (Account
 * Access): activation, classification, onboarding, each requirement, document
 * delivery, job-board and invoicing access, the exact restriction reason, and
 * the repairs an administrator may make (start onboarding for an existing
 * contractor, send documents, verify an already-signed copy on file).
 *
 * Both read GET endpoints backed by server/contractor-onboarding/eligibility.ts.
 * The server's marketplace gate remains the only authorization.
 */
import { describeDelivery } from "@/lib/onboarding-delivery";
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { AlertCircle, CheckCircle, Clock, ExternalLink } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { queryClient, getCsrfToken, API_BASE_URL } from "@/lib/queryClient";

export type RequirementState = "met" | "outstanding" | "submitted" | "changes_requested";
export interface Requirement { code: string; label: string; state: RequirementState; detail: string | null; owner: "contractor" | "administrator"; contractorLink: string | null }
export interface DocumentDelivery { kind: "contractor_agreement" | "w9"; label: string; state: string; message: string | null; canSend: boolean }
export interface Eligibility {
  applicable: true; workerId: string; companyId: string; employeeNumber: string | null;
  classification: { workerType: string; contractorType: string | null; label: string };
  activation: { active: boolean; status: string | null };
  lifecycle?: { state: string; label: string; closed: boolean; mergedInto: { workerId: string; employeeNumber: string | null } | null };
  identity?: { email: string | null; companyName: string | null; loginUsername: string | null; loginHasEmail: boolean; loginEmailMatchesWorker: boolean };
  account: { state: "active" | "disabled" | "none"; hasEmail: boolean; loginRole?: string | null; roleMismatch?: boolean };
  onboarding: { state: string; onboardingId: string | null; legacyExempt: boolean };
  requirements: Requirement[]; deliveries: DocumentDelivery[];
  jobBoard: { canBrowse: boolean; canSubmitProposals: boolean; reason: string | null };
  invoicing: { canOpen: boolean; canCreate: boolean; reason: string | null };
  gateMissing: string[]; restrictionReason: string | null;
  adminActions?: string[];
  documentsOnFile?: { id: string; name: string; documentType: string | null; uploadedAt: string | null }[];
}
type NotApplicable = { applicable: false; workerId: string; reason: string };

class HttpError extends Error { constructor(public status: number, message: string, public code?: string) { super(message); } }
async function call<T>(method: "GET" | "POST", url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (method !== "GET") { const t = getCsrfToken(); if (t) headers["x-csrf-token"] = t; }
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${API_BASE_URL}${url}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, credentials: "include", cache: "no-store" });
  let json: any = null; try { json = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw new HttpError(res.status, typeof json?.message === "string" ? json.message : res.statusText || "Request failed", json?.code);
  return json as T;
}

export const STATE_LABEL: Record<RequirementState, string> = {
  met: "Done", outstanding: "Outstanding", submitted: "Waiting for review", changes_requested: "Changes requested",
};
function StateBadge({ state }: { state: RequirementState }) {
  const cls = state === "met" ? "bg-green-100 text-green-800" : state === "submitted" ? "bg-blue-100 text-blue-800"
    : state === "changes_requested" ? "bg-amber-100 text-amber-800" : "bg-red-100 text-red-800";
  return <Badge variant="outline" className={`${cls} border-0`}>{STATE_LABEL[state]}</Badge>;
}

/** The outstanding items, in display order (pure; used by the UI and tests). */
export function outstandingRequirements(e: Pick<Eligibility, "requirements">): Requirement[] {
  return e.requirements.filter((r) => r.state !== "met");
}

// ─── contractor's own card ───────────────────────────────────────────────────

export function MyContractorRequirementsCard({ context }: { context: "jobs" | "invoices" | "dashboard" }) {
  const q = useQuery<Eligibility | null>({
    queryKey: ["/api/my-contractor-eligibility"],
    queryFn: async () => {
      try { return await call<Eligibility>("GET", "/api/my-contractor-eligibility"); }
      catch (e) { if (e instanceof HttpError && e.status === 404) return null; throw e; }
    },
    staleTime: 30_000,
  });
  const e = q.data;
  if (!e || e.gateMissing.length === 0) return null;
  const open = outstandingRequirements(e);
  const notStarted = e.onboarding.state === "not_started";
  const undelivered = e.deliveries.filter((d) => d.state === "unavailable" || d.state === "failed");
  const what = context === "invoices" ? "create invoices" : "submit proposals";
  return (
    <Card className="border-amber-300" data-testid="card-my-contractor-requirements">
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-2"><AlertCircle className="h-4 w-4 text-amber-600" />Before you can {what}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {context === "jobs" && e.jobBoard.canBrowse && <p className="text-muted-foreground">You can browse open jobs now. Submitting a proposal needs the items below.</p>}
        {notStarted ? (
          <p data-testid="text-onboarding-not-started">Your company has not started your contractor onboarding yet, so there is nothing for you to complete. Ask your administrator to start it from your Account Access record.</p>
        ) : (
          <ul className="space-y-2">
            {open.map((r) => (
              <li key={r.code} className="flex flex-wrap items-start justify-between gap-2" data-testid={`my-requirement-${r.code}`}>
                <div className="min-w-0">
                  <div className="font-medium flex items-center gap-2">{r.label} <StateBadge state={r.state} /></div>
                  {r.detail && <div className="text-xs text-muted-foreground">{r.detail}</div>}
                  {r.owner === "administrator" && r.state !== "met" && <div className="text-xs text-muted-foreground">Your administrator handles this step.</div>}
                </div>
                {r.contractorLink && (
                  <Link href={r.contractorLink}><Button size="sm" variant="outline" data-testid={`link-complete-${r.code}`}>Complete <ExternalLink className="h-3 w-3 ml-1" /></Button></Link>
                )}
              </li>
            ))}
          </ul>
        )}
        {undelivered.map((d) => (
          <p key={d.kind} className="text-xs rounded-md bg-muted p-2" data-testid={`my-delivery-${d.kind}`}>
            {d.label}: your company has not been able to send this document to you yet. Contact your administrator; you don't need to do anything until it arrives.
          </p>
        ))}
      </CardContent>
    </Card>
  );
}

// ─── administrator panel ─────────────────────────────────────────────────────

const ONBOARDING_LABEL: Record<string, string> = {
  not_started: "Not started", legacy_exempt: "Existing contractor (onboarding waived)", in_progress: "In progress",
  changes_requested: "Changes requested", verified: "Approved",
};
const DELIVERY_LABEL: Record<string, string> = {
  not_sent: "Not sent", sent: "Sent, awaiting signature", signed: "Signed", verified_existing_copy: "Signed copy on file verified",
  failed: "Delivery failed", unavailable: "Cannot be sent on this server",
};

export function ContractorAccessPanel({ workerId }: { workerId: string }) {
  const { toast } = useToast();
  const key = ["/api/workers", workerId, "contractor-eligibility"];
  const q = useQuery<Eligibility | NotApplicable>({ queryKey: key, queryFn: () => call("GET", `/api/workers/${workerId}/contractor-eligibility`) });
  const refresh = () => queryClient.invalidateQueries({ queryKey: key });
  const [confirmExempt, setConfirmExempt] = useState(false);
  const start = useMutation({
    mutationFn: () => call("POST", `/api/workers/${workerId}/contractor-onboarding/start`, { confirmEndsLegacyExemption: confirmExempt }),
    onSuccess: (r: any) => {
      refresh();
      const d = describeDelivery(r?.delivery);
      toast({ title: r?.outcome === "already_started" ? "Contractor onboarding is up to date" : "Contractor onboarding started", description: d.text || undefined, variant: d.ok ? undefined : "destructive" });
    },
    onError: (e: any) => toast({ title: e?.message || "Could not start onboarding", variant: "destructive" }),
  });
  const send = useMutation({
    mutationFn: (kind: string) => call("POST", `/api/contractor-onboarding/${(q.data as Eligibility).onboarding.onboardingId}/esign/${kind}`, {}),
    onSuccess: () => { refresh(); toast({ title: "Document sent" }); },
    onError: (e: any) => { refresh(); toast({ title: e?.message || "Could not send the document", variant: "destructive" }); },
  });
  const [verify, setVerify] = useState({ step: "", workerDocumentId: "", note: "", confirmSigned: false, currentPassword: "" });
  const verifyMut = useMutation({
    mutationFn: () => call("POST", `/api/contractor-onboarding/${(q.data as Eligibility).onboarding.onboardingId}/verify-existing-document`, verify),
    onSuccess: () => { refresh(); setVerify({ step: "", workerDocumentId: "", note: "", confirmSigned: false, currentPassword: "" }); toast({ title: "Signed copy verified" }); },
    onError: (e: any) => toast({ title: e?.message || "Could not verify the document", variant: "destructive" }),
  });

  if (q.isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (q.isError) return <p className="text-sm text-destructive" role="alert">{(q.error as Error).message}</p>;
  const e = q.data!;
  if (!e.applicable) return <p className="text-sm text-muted-foreground" data-testid="text-contractor-not-applicable">{e.reason}</p>;
  const actions = new Set(e.adminActions ?? []);

  const Row = ({ label, value, testId }: { label: string; value: React.ReactNode; testId: string }) => (
    <div className="flex justify-between gap-3 py-1 border-b last:border-0"><span className="text-muted-foreground">{label}</span><span className="text-right" data-testid={testId}>{value}</span></div>
  );
  const yesNo = (ok: boolean, yes: string, no: string) => ok
    ? <span className="inline-flex items-center gap-1 text-green-700"><CheckCircle className="h-3.5 w-3.5" />{yes}</span>
    : <span className="inline-flex items-center gap-1 text-red-700"><AlertCircle className="h-3.5 w-3.5" />{no}</span>;

  return (
    <div className="space-y-4 text-sm" data-testid="panel-contractor-access">
      {e.lifecycle?.closed && (
        <div className="rounded-md border border-red-300 bg-red-50 p-2 dark:bg-red-950/30" role="alert" data-testid="ca-closed">
          <p className="font-medium">{e.lifecycle.mergedInto ? "This is an archived duplicate record." : "This contractor record is terminated."}</p>
          <p>{e.lifecycle.mergedInto
            ? "It was merged into another record. Nothing can be sent, verified or approved here; use the surviving record."
            : "Nothing can be sent, verified or approved. Reactivate the worker record first if this contractor is returning."}</p>
          {e.lifecycle.mergedInto && (
            <Button size="sm" variant="outline" className="mt-2" asChild data-testid="button-ca-open-survivor">
              <Link href={`/app/employee?tab=employee&worker=${encodeURIComponent(e.lifecycle.mergedInto.workerId)}`}>
                Open surviving record{e.lifecycle.mergedInto.employeeNumber ? ` #${e.lifecycle.mergedInto.employeeNumber}` : ""}
              </Link>
            </Button>
          )}
        </div>
      )}
      <div>
        <Row label="Worker number" testId="ca-number" value={e.employeeNumber ? `#${e.employeeNumber}` : "Not assigned yet"} />
        {e.identity && <Row label="Company" testId="ca-company" value={e.identity.companyName ?? "—"} />}
        {e.identity && <Row label="Email" testId="ca-email" value={e.identity.email ?? <span className="text-amber-700">None on file</span>} />}
        <Row label="Status" testId="ca-activation" value={e.lifecycle
          ? (e.lifecycle.state === "active" ? yesNo(true, e.lifecycle.label, "")
            : e.lifecycle.closed ? yesNo(false, "", e.lifecycle.label)
            : <span className="inline-flex items-center gap-1 text-amber-700"><Clock className="h-3.5 w-3.5" />{e.lifecycle.label}</span>)
          : yesNo(e.activation.active, "Active", `Not active (${e.activation.status ?? "unknown"})`)} />
        <Row label="Sign-in" testId="ca-account" value={e.account.state === "none" ? "None"
          : `${e.account.state === "active" ? "Active" : "Disabled"}${e.identity?.loginUsername ? ` — username ${e.identity.loginUsername}` : ""}${e.identity && !e.identity.loginHasEmail ? " (no email on login)" : e.identity && !e.identity.loginEmailMatchesWorker ? " (login email differs from worker email)" : ""}`} />
        {e.account.roleMismatch && (
          <Row label="Sign-in role" testId="ca-login-role" value={e.onboarding.state === "verified"
            ? <span className="inline-flex items-center gap-2 text-amber-700">Employee (should be Contractor)
                <Button type="button" size="sm" variant="outline" disabled={start.isPending} onClick={() => start.mutate()} data-testid="button-ca-correct-role">Correct to Contractor</Button></span>
            : <span className="text-amber-700">Employee — becomes Contractor when onboarding is approved</span>} />
        )}
        <Row label="Classification" testId="ca-classification" value={e.classification.label} />
        <Row label="Onboarding" testId="ca-onboarding" value={ONBOARDING_LABEL[e.onboarding.state] ?? e.onboarding.state} />
        <Row label="Job board" testId="ca-jobboard" value={e.jobBoard.canSubmitProposals ? yesNo(true, "Browse and submit", "") : e.jobBoard.canBrowse ? <span className="inline-flex items-center gap-1 text-amber-700"><Clock className="h-3.5 w-3.5" />Browse only</span> : yesNo(false, "", "No access")} />
        <Row label="Invoicing" testId="ca-invoicing" value={e.invoicing.canCreate ? yesNo(true, "Can create invoices", "") : e.invoicing.canOpen ? <span className="inline-flex items-center gap-1 text-amber-700"><Clock className="h-3.5 w-3.5" />View only</span> : yesNo(false, "", "No access")} />
      </div>
      {e.restrictionReason && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-2 dark:bg-amber-950/30" data-testid="ca-restriction"><span className="font-medium">Why access is restricted: </span>{e.restrictionReason}</div>
      )}

      {e.requirements.length > 0 && (
        <div>
          <h4 className="font-medium mb-1">Mandatory requirements</h4>
          <ul className="space-y-1">
            {e.requirements.map((r) => (
              <li key={r.code} className="flex justify-between gap-2" data-testid={`ca-requirement-${r.code}`}>
                <div><div>{r.label}</div>{r.detail && <div className="text-xs text-muted-foreground">{r.detail}</div>}</div>
                <StateBadge state={r.state} />
              </li>
            ))}
          </ul>
        </div>
      )}

      {e.deliveries.length > 0 && (
        <div>
          <h4 className="font-medium mb-1">Document delivery and signature</h4>
          <ul className="space-y-1">
            {e.deliveries.map((d) => (
              <li key={d.kind} className="flex justify-between gap-2" data-testid={`ca-delivery-${d.kind}`}>
                <div><div>{d.label}: {DELIVERY_LABEL[d.state] ?? d.state}</div>{d.message && <div className="text-xs text-muted-foreground">{d.message}</div>}</div>
                {d.canSend && <Button type="button" size="sm" variant="outline" disabled={send.isPending} onClick={() => send.mutate(d.kind)} data-testid={`button-ca-send-${d.kind}`}>Send</Button>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {actions.has("add_email") && <p className="text-xs text-muted-foreground">No email address on file. Add one on the employee record so documents and notices can be delivered.</p>}

      {actions.has("start_onboarding") && (
        <div className="rounded-md border p-3 space-y-2">
          <p>This contractor was added without Contractor Onboarding, so none of the requirements can be completed. Start it for this existing contractor; their number, invoices and history are kept.</p>
          {e.onboarding.legacyExempt && (
            <label className="flex items-center gap-2"><Checkbox checked={confirmExempt} onCheckedChange={(v) => setConfirmExempt(!!v)} data-testid="checkbox-ca-confirm-exempt" />Starting ends this contractor's existing-contractor waiver until onboarding is approved.</label>
          )}
          <Button type="button" size="sm" disabled={start.isPending || (e.onboarding.legacyExempt && !confirmExempt)} onClick={() => start.mutate()} data-testid="button-ca-start-onboarding">Start contractor onboarding</Button>
        </div>
      )}

      {actions.has("verify_existing_document") && (
        <div className="rounded-md border p-3 space-y-2" data-testid="form-ca-verify-existing">
          <p className="font-medium">Verify an already-signed copy on file</p>
          {!e.documentsOnFile?.length ? (
            <p className="text-xs text-muted-foreground">No signed PDF is on file. Upload it to this employee's Documents first.</p>
          ) : (
            <>
              <div className="grid gap-1"><Label>Requirement</Label>
                <Select value={verify.step} onValueChange={(v) => setVerify((f) => ({ ...f, step: v }))}>
                  <SelectTrigger data-testid="select-ca-verify-step"><SelectValue placeholder="Choose" /></SelectTrigger>
                  <SelectContent>
                    {e.requirements.filter((r) => (r.code === "contractor_agreement" || r.code === "w9") && r.state !== "met" && r.state !== "submitted")
                      .map((r) => <SelectItem key={r.code} value={r.code}>{r.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1"><Label>Document on file</Label>
                <Select value={verify.workerDocumentId} onValueChange={(v) => setVerify((f) => ({ ...f, workerDocumentId: v }))}>
                  <SelectTrigger data-testid="select-ca-verify-document"><SelectValue placeholder="Choose" /></SelectTrigger>
                  <SelectContent>{e.documentsOnFile.map((d) => <SelectItem key={d.id} value={d.id}>{d.name}{d.documentType ? ` (${d.documentType})` : ""}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="grid gap-1"><Label>What you checked</Label><Textarea value={verify.note} maxLength={500} onChange={(ev) => setVerify((f) => ({ ...f, note: ev.target.value }))} data-testid="input-ca-verify-note" /></div>
              <label className="flex items-center gap-2"><Checkbox checked={verify.confirmSigned} onCheckedChange={(v) => setVerify((f) => ({ ...f, confirmSigned: !!v }))} data-testid="checkbox-ca-verify-confirm" />I opened this document and it is complete and signed by the contractor.</label>
              <div className="grid gap-1"><Label>Your sign-in password or PIN</Label><p className="text-xs text-muted-foreground">Enter what you type to sign in. If you sign in with your worker number and PIN, enter your PIN — not a saved browser password.</p><Input type="password" autoComplete="off" value={verify.currentPassword} onChange={(ev) => setVerify((f) => ({ ...f, currentPassword: ev.target.value }))} data-testid="input-ca-verify-password" /></div>
              <Button type="button" size="sm" disabled={verifyMut.isPending || !verify.step || !verify.workerDocumentId || !verify.note.trim() || !verify.confirmSigned || !verify.currentPassword}
                onClick={() => verifyMut.mutate()} data-testid="button-ca-verify-existing">Verify signed copy</Button>
              <p className="text-xs text-muted-foreground">The file is copied into encrypted private storage. The W-9 is still reviewed during approval.</p>
            </>
          )}
        </div>
      )}

      {actions.has("review_onboarding") && (
        <Link href="/app/contractor-hub/onboarding"><Button size="sm" variant="outline" data-testid="link-ca-review">Open the onboarding review queue</Button></Link>
      )}
    </div>
  );
}


/** What the server returns with "A worker with this email already exists in your company." */
export interface ExistingWorkerSummary {
  workerId: string; firstName: string | null; lastName: string | null; employeeNumber: string | null;
  workerType: string | null; onboardingId: string | null; onboardingStatus: string | null;
  nextAction: "start" | "resume" | "verified" | "employee" | "closed";
}

/**
 * Shown instead of a dead-end duplicate-email error: the existing worker and
 * the one next step — Start onboarding, Resume onboarding, or View — using the
 * same Contractor access panel as the Workers page (no new record is created).
 */
export function ExistingWorkerNotice({ worker, onDismiss }: { worker: ExistingWorkerSummary; onDismiss?: () => void }) {
  const [open, setOpen] = useState(false);
  const name = [worker.firstName, worker.lastName].filter(Boolean).join(" ") || "This worker";
  const num = worker.employeeNumber ? ` (#${worker.employeeNumber})` : "";
  const primary = worker.nextAction === "start" ? "Start onboarding" : worker.nextAction === "resume" ? "Resume onboarding" : worker.nextAction === "verified" ? "View contractor access" : null;
  const line = worker.nextAction === "start" ? "They have no contractor onboarding yet. Start it for this existing record; their number, documents, contracts, invoices and payments are kept."
    : worker.nextAction === "resume" ? "Their contractor onboarding is already open. Resume it to see what is outstanding."
    : worker.nextAction === "verified" ? "Their contractor onboarding is already approved."
    : worker.nextAction === "closed" ? "That record is terminated, so no new onboarding can be started on it. Open it to review or reactivate it; do not create another record."
    : "They are on file as an employee, so contractor onboarding does not apply. Open their record to change their classification first.";
  return (
    <div className="rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/30 p-3 text-sm space-y-2" role="status" data-testid="notice-existing-worker">
      <p><span className="font-medium">{name}{num}</span> already exists in this company with this email. {line}</p>
      <div className="flex flex-wrap gap-2">
        {primary && <Button type="button" size="sm" onClick={() => setOpen(true)} data-testid={`button-existing-${worker.nextAction}`}>{primary}</Button>}
        <Button size="sm" variant="outline" asChild data-testid="button-existing-view-worker">
          <Link href={`/app/employee?tab=employee&worker=${encodeURIComponent(worker.workerId)}`}>View existing worker</Link>
        </Button>
        {onDismiss && <Button type="button" size="sm" variant="ghost" onClick={onDismiss}>Dismiss</Button>}
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Contractor access — {name}{num}</DialogTitle></DialogHeader>
          <ContractorAccessPanel workerId={worker.workerId} />
        </DialogContent>
      </Dialog>
    </div>
  );
}
