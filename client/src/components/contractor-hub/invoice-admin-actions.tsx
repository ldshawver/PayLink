/**
 * Administrator status controls for one contractor invoice, using the
 * existing lifecycle routes:
 *   draft     → Edit invoice (PATCH), Finalize & submit (POST /submit)
 *   submitted → Approve invoice (POST /approve), Return to draft (POST /return-to-draft)
 * Approved invoices continue through the existing Payments tab. Void, Mark as
 * Duplicate and Archive stay where they were. The server enforces every rule;
 * this component shows its validation problems next to the action.
 */
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { AlertCircle, CheckCircle, Pencil, RotateCcw, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { queryClient, getCsrfToken, API_BASE_URL } from "@/lib/queryClient";

type Problem = { code: string; field: string | null; message: string };
class InvoiceActionError extends Error {
  constructor(message: string, public code?: string, public problems: Problem[] = []) { super(message); }
}
async function send<T = any>(method: "POST" | "PATCH", url: string, body: unknown): Promise<T> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const t = getCsrfToken(); if (t) headers["x-csrf-token"] = t;
  const res = await fetch(`${API_BASE_URL}${url}`, { method, headers, body: JSON.stringify(body), credentials: "include", cache: "no-store" });
  let json: any = null; try { json = await res.json(); } catch { /* empty */ }
  if (!res.ok) {
    const guidance: string[] = Array.isArray(json?.guidance) ? json.guidance : [];
    const problems: Problem[] = Array.isArray(json?.problems) ? json.problems
      : guidance.map((g) => ({ code: "contractor_onboarding", field: null, message: g }));
    throw new InvoiceActionError(typeof json?.message === "string" ? json.message : "The action failed.", json?.code, problems);
  }
  return json as T;
}

export interface AdminInvoice {
  id: string; status: string; invoiceNumber?: string | null; amount?: string | null; invoiceDate?: string | null; dueDate?: string | null;
  description?: string | null; paymentTerms?: string | null; notes?: string | null;
}

/** Which controls apply to a status (pure; used by the UI and tests). */
export function adminInvoiceControls(status: string): Array<"edit" | "finalize" | "approve" | "return_to_draft"> {
  if (status === "draft") return ["edit", "finalize"];
  if (status === "submitted") return ["approve", "return_to_draft"];
  return [];
}

const refresh = () => {
  queryClient.invalidateQueries({ queryKey: ["/api/contractor-invoices"] });
};
const day = (v?: string | null) => (v ? String(v).slice(0, 10) : "");

export function InvoiceAdminActions({ invoice, compact = false, onDone }: { invoice: AdminInvoice; compact?: boolean; onDone?: () => void }) {
  const { toast } = useToast();
  const controls = adminInvoiceControls(invoice.status);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [editOpen, setEditOpen] = useState(false);
  const [form, setForm] = useState({ invoiceDate: "", dueDate: "", amount: "", description: "", paymentTerms: "", notes: "" });
  const [returnOpen, setReturnOpen] = useState(false);
  const [returnReason, setReturnReason] = useState("");
  const [needsOverride, setNeedsOverride] = useState(false);
  const [override, setOverride] = useState({ confirmed: false, reason: "" });

  const fail = (title: string) => (e: any) => {
    setProblems(e instanceof InvoiceActionError ? e.problems : []);
    if (e?.code === "APPROVAL_BASIS_REQUIRED") setNeedsOverride(true);
    toast({ title, description: compact && (e?.problems?.length || e?.code === "APPROVAL_BASIS_REQUIRED") ? `${e.message} Open the invoice for details.` : e?.message, variant: "destructive" });
  };
  const done = (title: string) => () => { setProblems([]); refresh(); toast({ title }); onDone?.(); };

  const save = useMutation({
    mutationFn: () => send("PATCH", `/api/contractor-invoices/${invoice.id}`, {
      invoiceDate: form.invoiceDate || null, dueDate: form.dueDate || null, amount: form.amount,
      description: form.description, paymentTerms: form.paymentTerms, notes: form.notes,
    }),
    onSuccess: () => { setEditOpen(false); done("Invoice saved")(); },
    onError: fail("Could not save the invoice"),
  });
  const finalize = useMutation({ mutationFn: () => send("POST", `/api/contractor-invoices/${invoice.id}/submit`, {}), onSuccess: done("Invoice finalized and submitted"), onError: fail("This invoice cannot be finalized yet") });
  const approve = useMutation({
    mutationFn: () => send("POST", `/api/contractor-invoices/${invoice.id}/approve`, !compact && needsOverride ? { managerOverride: true, overrideReason: override.reason } : {}),
    onSuccess: () => { setNeedsOverride(false); done("Invoice approved. Record payment from the Payments tab.")(); },
    onError: fail("Could not approve the invoice"),
  });
  const returnToDraft = useMutation({
    mutationFn: () => send("POST", `/api/contractor-invoices/${invoice.id}/return-to-draft`, { reason: returnReason }),
    onSuccess: () => { setReturnOpen(false); setReturnReason(""); done("Invoice returned to draft")(); },
    onError: fail("Could not return the invoice to draft"),
  });

  if (!controls.length) return null;
  const size = compact ? "sm" : "default";
  const cls = compact ? "h-7 text-xs" : "";
  const stop = (e: React.MouseEvent) => e.stopPropagation();

  return (
    <div className={compact ? "flex items-center gap-1" : "space-y-2"} onClick={stop} data-testid={`invoice-admin-actions-${invoice.id}`}>
      <div className="flex flex-wrap gap-2">
        {controls.includes("edit") && (
          <Button size={size} variant="outline" className={cls} data-testid={`btn-admin-edit-invoice-${invoice.id}`}
            onClick={() => { setForm({ invoiceDate: day(invoice.invoiceDate), dueDate: day(invoice.dueDate), amount: String(invoice.amount ?? ""), description: invoice.description ?? "", paymentTerms: invoice.paymentTerms ?? "", notes: invoice.notes ?? "" }); setEditOpen(true); }}>
            <Pencil className="h-3 w-3 mr-1" /> Edit
          </Button>
        )}
        {controls.includes("finalize") && (
          <Button size={size} className={cls} disabled={finalize.isPending} onClick={() => finalize.mutate()} data-testid={`btn-admin-finalize-invoice-${invoice.id}`}>
            <Send className="h-3 w-3 mr-1" /> Finalize &amp; submit
          </Button>
        )}
        {controls.includes("approve") && (
          <Button size={size} className={cls} disabled={approve.isPending || (!compact && needsOverride && (!override.confirmed || !override.reason.trim()))} onClick={() => approve.mutate()} data-testid={`btn-admin-approve-invoice-${invoice.id}`}>
            <CheckCircle className="h-3 w-3 mr-1" /> Approve invoice
          </Button>
        )}
        {controls.includes("return_to_draft") && (
          <Button size={size} variant="outline" className={cls} onClick={() => setReturnOpen(true)} data-testid={`btn-admin-return-invoice-${invoice.id}`}>
            <RotateCcw className="h-3 w-3 mr-1" /> Return to draft
          </Button>
        )}
      </div>

      {!compact && needsOverride && (
        <div className="rounded-md border border-amber-300 p-3 space-y-2 text-sm" data-testid="invoice-approve-override">
          <p>This invoice has no approved proposal or active contract. Approving it needs a manager override.</p>
          <label className="flex items-center gap-2"><Checkbox checked={override.confirmed} onCheckedChange={(v) => setOverride((o) => ({ ...o, confirmed: !!v }))} />I reviewed this invoice and approve it without a proposal.</label>
          <Input placeholder="Reason for the override" value={override.reason} onChange={(e) => setOverride((o) => ({ ...o, reason: e.target.value }))} data-testid="input-invoice-override-reason" />
        </div>
      )}

      {!compact && problems.length > 0 && (
        <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm" data-testid="invoice-action-problems">
          <p className="font-medium flex items-center gap-1"><AlertCircle className="h-4 w-4" />Fix these first:</p>
          <ul className="list-disc ml-5 mt-1">{problems.map((p, i) => <li key={i} data-testid={`invoice-problem-${p.code}`}>{p.message}</li>)}</ul>
        </div>
      )}

      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent onClick={stop}>
          <DialogHeader><DialogTitle>Edit draft invoice #{invoice.invoiceNumber || invoice.id.slice(0, 8)}</DialogTitle></DialogHeader>
          <p className="text-xs text-muted-foreground">The invoice number, contractor, contract and line items are kept. Changes are recorded in the audit trail.</p>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1"><Label>Invoice date</Label><Input type="date" value={form.invoiceDate} onChange={(e) => setForm((f) => ({ ...f, invoiceDate: e.target.value }))} data-testid="input-admin-invoice-date" /></div>
            <div className="grid gap-1"><Label>Due date</Label><Input type="date" value={form.dueDate} onChange={(e) => setForm((f) => ({ ...f, dueDate: e.target.value }))} /></div>
            <div className="grid gap-1"><Label>Amount</Label><Input inputMode="decimal" value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} data-testid="input-admin-invoice-amount" /></div>
            <div className="grid gap-1"><Label>Payment terms</Label><Input value={form.paymentTerms} onChange={(e) => setForm((f) => ({ ...f, paymentTerms: e.target.value }))} /></div>
          </div>
          <div className="grid gap-1"><Label>Description</Label><Textarea value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} /></div>
          <div className="grid gap-1"><Label>Notes</Label><Textarea value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} /></div>
          <DialogFooter><Button disabled={save.isPending} onClick={() => save.mutate()} data-testid="btn-admin-save-invoice">Save draft</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={returnOpen} onOpenChange={setReturnOpen}>
        <DialogContent onClick={stop}>
          <DialogHeader><DialogTitle>Return invoice to draft</DialogTitle></DialogHeader>
          <div className="grid gap-1"><Label>What needs to be corrected</Label><Textarea value={returnReason} maxLength={1000} onChange={(e) => setReturnReason(e.target.value)} data-testid="input-return-reason" /></div>
          <DialogFooter><Button disabled={returnToDraft.isPending || !returnReason.trim()} onClick={() => returnToDraft.mutate()} data-testid="btn-confirm-return-invoice">Return to draft</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
