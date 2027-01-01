import { useState, useCallback, useEffect, useRef, Component } from "react";
import { WorkflowNote, type Workflow } from "@/components/contractor-hub/workflow-note";
import { useLocation } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest, getCsrfToken } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useTrial } from "@/hooks/use-trial";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Separator } from "@/components/ui/separator";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn, normalizeTemplate } from "@/lib/utils";
import {
  FileText, Plus, Send, CheckCircle, XCircle, Clock, DollarSign, AlertTriangle,
  Edit, Trash2, Eye, ChevronRight, Sparkles, Paperclip, History, RotateCcw,
  Bell, Download, Upload, ArrowLeft, Bot, Loader2, TrendingUp, Users, Printer,
  Building2, Calendar, Tag, Shield, Lock, CheckCheck, FilePlus,
  LayoutDashboard, Receipt, FolderOpen, MessageSquare, Palette,
  Settings, FileSignature, CreditCard, Package, ChevronDown, ChevronUp,
  ExternalLink, Info, AlertCircle, ThumbsUp, ThumbsDown, MessageCircle,
  Briefcase, Layers, SlidersHorizontal, ArrowUpDown, Globe, Phone, Mail,
  Image, Paintbrush, CheckSquare, Search, Archive, X, Filter, BellOff,
  FileCheck, Banknote, ShieldCheck, Link2, Copy, MoreHorizontal, Ban, Reply, RefreshCw,
  ArrowLeftRight, PenLine, GitBranch, HandshakeIcon, UserPlus, ClipboardList,
  UserCheck
} from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { JobBoardSection, JobBoardSummaryCard, ProposalReviewQueue, awaitingReviewCount, jobBoardViewsFor, useProposalQueue } from "@/components/contractor-hub/job-board";
import { InvoiceAdminActions } from "@/components/contractor-hub/invoice-admin-actions";
import { MyContractorRequirementsCard, ExistingWorkerNotice, type ExistingWorkerSummary } from "@/components/contractor-hub/contractor-requirements";
import { canShowContractSignatureActions, getDocumensoDisabledReason, buildContractorHubProposalRoute, buildContractorHubInvoiceRoute, isDocumensoManagedContract, canManuallyActivateContract } from "@/lib/contractSignatureActions";

// ─── Error Boundary ──────────────────────────────────────────────────────────
class ProposalErrorBoundary extends Component<
  { children: React.ReactNode },
  { hasError: boolean; error?: Error }
> {
  constructor(props: any) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }
  componentDidCatch() {}
  render() {
    if (this.state.hasError) {
      return (
        <div className="flex flex-col items-center justify-center h-full p-8 text-center gap-4">
          <AlertCircle className="h-10 w-10 text-destructive" />
          <div>
            <p className="font-semibold text-sm">Something went wrong loading this view.</p>
            <p className="text-xs text-muted-foreground mt-1">{this.state.error?.message || "Unexpected error"}</p>
          </div>
          <Button variant="outline" size="sm" onClick={() => this.setState({ hasError: false })}>
            Try again
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}

// ─── Types ───────────────────────────────────────────────────────────────────

type HubSection = "dashboard" | "jobs" | "proposals" | "contracts" | "invoices" | "documents" | "signatures" | "onboarding" | "payments" | "messages" | "branding" | "settings" | "trade";

interface Proposal {
  id: string; proposalNumber: string; title: string; description: string;
  status: string; companyId: string; contractorId: string; issueDate: string;
  expirationDate?: string; amount?: string; subtotal?: string; taxAmount?: string;
  discountAmount?: string; currency?: string; scopeOfWork?: string; assumptions?: string;
  exclusions?: string; allowances?: string; materials?: string; warrantyNotes?: string;
  scheduleNotes?: string; internalNotes?: string; clientMessage?: string; estimatorName?: string;
  paymentTerms?: string; changeOrderTerms?: string; notes?: string; terms?: string;
  version?: number; revisionOfId?: string; isChangeOrder?: boolean;
  clientName?: string; clientEmail?: string;
  approvalName?: string; approvalEmail?: string; approvalAt?: string;
  aiGeneratedSummary?: string; sentAt?: string; viewedAt?: string; createdAt: string;
  workType?: string; paymentType?: string; estimatedHours?: string; estimatedLaborBudget?: string;
  tradeOffered?: string; tradeValue?: string; tradeTerms?: string;
  templateId?: string; brandingId?: string;
  projectClass?: string; costCenter?: string; laborMaterialsSplit?: string; urgency?: string;
  siteNotes?: string; clientRequirements?: string; estimatedStartDate?: string; estimatedEndDate?: string;
  tradeCategory?: string;
  shareToken?: string;
  convertedToInvoiceId?: string | null;
  convertedToContractId?: string | null;
  rejectionReason?: string | null;
  lastSentEventNotes?: string;
  isArchived?: boolean;
  editableBy?: string;
  responseRequiredBy?: string;
  contractorEmail?: string;
  companyName?: string;
  counterofferTerms?: string;
  counterofferNotes?: string;
  archivedAt?: string;
  archiveReason?: string;
  workflowContractId?: string | null;
  workflowContractCreatedAt?: string | null;
  workflowInvoiceCount?: number;
  workflowLastEvent?: string | null;
  workflowError?: string | null;
  workflowStage?: string | null;
  workflow?: Workflow;
}

interface ContractorBranding {
  id?: string; companyName?: string; tagline?: string; logoUrl?: string;
  accentColor?: string; contactEmail?: string; contactPhone?: string; website?: string;
}

interface SigningDocument {
  id: string;
  documentId: string;
  documentName: string;
  type: string;
  relatedEntity?: string;
  recipient?: string;
  recipientEmail?: string;
  status: string;
  sentDate?: string;
  signedDate?: string;
  signingUrl?: string;
  completedPdfUrl?: string;
  auditUrl?: string;
  documensoDocumentId?: string;
}

interface ProposalVersion {
  id: string; proposalId: string; version: number; changeNotes?: string;
  snapshotJson: any; createdAt: string; createdByUserId?: string;
}

interface LineItem {
  id: string; proposalId: string; name: string; description?: string; category?: string;
  quantity: string; unit?: string; unitPrice: string; lineTotal: string;
  taxable: boolean; optional: boolean; selected: boolean; sortOrder: number; aiGenerated: boolean;
}

// Helper: build the invoice terms list based on company settings
function buildInvoiceTermsList(ts: Record<string, any> = {}): { title: string; text: string }[] {
  const pmList = ["ACH/bank transfer", "credit card", "PayPal", "Venmo", "Cash App", "Apple Pay"];
  if (ts.allowTradeBarter) pmList.push("approved trade/barter");
  if (ts.allowRentCredit) pmList.push("approved rent credits");
  const terms: { title: string; text: string }[] = [
    { title: "Payment Due Date", text: ts.customPaymentTermsText || "Payment is due Net 30 from the invoice issue date unless otherwise agreed in writing." },
    { title: "Accepted Payment Methods", text: pmList.join(", ") + "." },
  ];
  if (ts.allowTradeBarter || ts.allowRentCredit) {
    terms.push({ title: "Trade, Barter & Rent Credit Payments", text: "Payment may be accepted as goods, services, labor, barter, rent credit, housing accommodation, or other mutually agreed consideration only if approved in writing by both parties. The agreed value must be documented. Unless agreed in writing, invoices remain due in cash. Partial trade/rent credit does not waive collection of any remaining balance." });
  }
  terms.push(
    { title: "Approval Required for Additional Work", text: "No work outside the approved scope is billable unless authorized in writing before the work is performed." },
    { title: "Right to Inspect and Reject Work", text: "The business/client may inspect all work. Payment does not equal acceptance of defective, incomplete, unauthorized, non-compliant, or substandard work." },
    { title: "Payment Contingent Upon Satisfactory Completion", text: "Invoices are payable only for satisfactorily completed and approved work. The business may withhold disputed amounts until issues are resolved." },
  );
  if (ts.requireDocumentationBeforePayment !== false) {
    terms.push({ title: "Documentation Requirement", text: "Contractor must provide records of hours, materials, receipts, work performed, and supporting documentation upon request before payment is due." });
  }
  terms.push(
    { title: "No Guaranteed Hours", text: "Contractor is not guaranteed minimum hours, future work, continued engagement, or project duration." },
    { title: "Independent Contractor Status", text: "Contractor is independent and responsible for taxes, licenses, insurance, tools, business expenses, and compliance obligations. Nothing creates an employee relationship." },
    { title: "Correction of Defective Work", text: "Contractor must correct defective workmanship at no additional cost within a reasonable time after notice." },
  );
  if (ts.allowSetoffDefectiveWork !== false) {
    terms.push({ title: "Setoff Rights", text: "The business may deduct costs caused by contractor defects, unfinished work, damage, replacement materials, repair costs, or third-party correction work from amounts otherwise owed." });
  }
  terms.push(
    { title: "Unauthorized Purchases", text: "Contractor may not buy materials, tools, services, or supplies on behalf of the business without prior written approval. Unauthorized purchases are contractor's responsibility." },
    { title: "Work Progress / Termination", text: "Failure to make reasonable progress, follow instructions, or complete work properly may result in suspension or termination without further obligation except for approved completed work." },
    { title: "Indemnification", text: "Contractor is responsible for damages caused by negligence, willful misconduct, defective workmanship, code violations, or unauthorized work." },
    { title: "Photographic / Video Documentation", text: "The business may document the project with photos, video, inspections, third-party evaluations, and work logs to verify completion, quality, and payment disputes." },
    { title: "No Waiver by Payment", text: "Payment of any invoice does not waive defects, claims, damages, dispute rights, setoff rights, or the right to later challenge incomplete or defective work." },
  );
  if (ts.showCaliforniaLateFee !== false) {
    terms.push(
      { title: "Late Fees", text: "Late fee: $25 for invoices up to $250. $50 for invoices of $250.01 or greater." },
      { title: "Interest on Overdue Balances", text: "Overdue balances may accrue 2% monthly interest, but only up to the maximum amount allowed under California law." },
      { title: "Governing Law", text: "California law applies." },
    );
  }
  return terms;
}

interface Invoice {
  id: string; invoiceNumber?: string; title?: string; invoiceType?: string;
  status: string; companyId?: string; contractorId: string;
  invoiceDate: string; dueDate?: string; amount: string; taxAmount?: string;
  discountAmount?: string; amountPaid?: string; balanceDue?: string;
  proposalId?: string; proposalReference?: string; description?: string; paymentTerms?: string;
  paidAt?: string; createdAt: string; reminderEnabled?: boolean;
  lastReminderSentAt?: string;
  voidedAt?: string; voidReason?: string; duplicateOfInvoiceId?: string;
  rejectedAt?: string; rejectionReason?: string;
  paymentMethodType?: string; nonCashPaymentDescription?: string;
  agreedTradeValue?: string; rentCreditAmount?: string;
  writtenApprovalAttached?: boolean; disputedAmount?: string;
  approvedAmount?: string; withheldAmount?: string;
  setoffAmount?: string; setoffReason?: string;
  is1099Reportable?: boolean; jobId?: string; costCenterId?: string;
  templateId?: string; brandingId?: string;
  contractorName?: string; companyName?: string;
  archivedToDocumentsAt?: string; archivedDocumentId?: string;
  isArchived?: boolean;
}

interface Payment {
  id: string; invoiceId: string; amount: string; paymentMethod?: string;
  referenceNumber?: string; notes?: string; paidAt: string; status: string;
}

interface ProposalEvent {
  id: string; proposalId: string; eventType: string; oldStatus?: string;
  newStatus?: string; actorName?: string; actorEmail?: string; notes?: string; createdAt: string;
}

interface Negotiation {
  id: string; proposalId: string; direction: "company_to_contractor" | "contractor_to_company";
  status: "pending" | "accepted" | "rejected";
  proposedAmount?: string; proposedHours?: string; proposedTerms?: string; proposedTradeTerms?: string;
  counterNotes?: string; responseNotes?: string; respondedAt?: string; createdAt: string;
  initiatedByUserId?: string; initiatedByWorkerId?: string;
}

interface Signer {
  id: string;
  contractId: string;
  name: string;
  email?: string;
  role?: string;
  signerType?: string;
  workerId?: string;
  userId?: string;
  order?: number;
  status: "draft" | "unsent" | "pending" | "sent" | "viewed" | "signed" | "canceled" | "failed" | "declined" | "revoked" | "replaced";
  signedAt?: string;
  sentAt?: string;
  lastSentAt?: string;
  signingUrl?: string;
  documensoSigningUrl?: string;
  isRequired?: boolean;
  reminderRecipientSetting?: string;
  signatureData?: string;
  createdAt?: string;
}

interface Contract {
  id: string;
  contractNumber?: string;
  title?: string;
  status: string;
  contractType?: string;
  contractorId: string;
  contractorName?: string;
  contractorEmail?: string;
  companyId?: string;
  companyName?: string;
  proposalId?: string;
  startDate?: string;
  endDate?: string;
  totalValue?: string;
  value?: string;
  currency?: string;
  paymentType?: string;
  paymentTerms?: string;
  scopeOfWork?: string;
  description?: string;
  specialTerms?: string;
  bodyMarkdown?: string;
  tradeDetails?: string;
  tradeValue?: string;
  sentAt?: string;
  fullySignedAt?: string;
  voidedAt?: string;
  voidReason?: string;
  createdAt: string;
  updatedAt?: string;
  jobId?: string;
  costCenterId?: string;
  archivedToDocumentsAt?: string;
  archivedDocumentId?: string;
  archivedByUserId?: string;
  archiveReason?: string;
  isArchived?: boolean;
  documensoDocumentId?: string;
  documensoSigningUrl?: string;
  signingUrl?: string;
  signedDocumentUrl?: string;
  invoiceId?: string;
  invoiceStatus?: string;
  invoiceAutoCreateError?: string;
  approvedProposalTitle?: string;
  approvedProposalNumber?: string;
  signers?: Signer[];
}

interface ContractorNotification {
  id: string;
  workerId?: string | null;
  userId?: string | null;
  companyId?: string | null;
  notificationType: string;
  title: string;
  body?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  isRead: boolean;
  readAt?: string | null;
  actionUrl?: string | null;
  createdAt: string;
}

interface ContractorReminder {
  id: string;
  workerId?: string | null;
  userId?: string | null;
  companyId?: string | null;
  entityType: string;
  entityId?: string | null;
  reminderType: string;
  title: string;
  notes?: string | null;
  scheduledAt: string;
  channel: string;
  status: string;
  sentAt?: string | null;
  dismissedAt?: string | null;
  createdAt: string;
}

// ─── Notification Helpers ─────────────────────────────────────────────────────

function getNotificationIcon(type: string) {
  if (type.startsWith("proposal")) return FileText;
  if (type.startsWith("contract")) return FileSignature;
  if (type.startsWith("invoice")) return Receipt;
  if (type.startsWith("payment")) return Banknote;
  if (type === "reminder") return Clock;
  return Bell;
}

function getNotificationColor(type: string): string {
  if (type === "proposal_approved" || type === "contract_signed" || type === "invoice_paid" || type === "payment_received") return "text-green-600";
  if (type === "proposal_rejected" || type === "invoice_rejected") return "text-red-600";
  if (type === "proposal_revision_requested" || type === "proposal_countered") return "text-amber-600";
  if (type === "proposal_submitted" || type === "invoice_submitted" || type === "contract_sent") return "text-blue-600";
  return "text-muted-foreground";
}

function fmtRelativeTime(dateStr: string): string {
  const d = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  if (diffMins < 1) return "just now";
  if (diffMins < 60) return `${diffMins}m ago`;
  const diffHrs = Math.floor(diffMins / 60);
  if (diffHrs < 24) return `${diffHrs}h ago`;
  const diffDays = Math.floor(diffHrs / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  return fmtDate(dateStr);
}

// ─── Notification Bell ────────────────────────────────────────────────────────

function NotificationBell({ onNavigate }: { onNavigate: (section: HubSection, entityId?: string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const { data: notifications = [], refetch } = useQuery<ContractorNotification[]>({
    queryKey: ["/api/contractor-notifications"],
    select: (data: any) => snakeToCamel(data) as ContractorNotification[],
    refetchInterval: 30000,
  });

  const unreadCount = notifications.filter(n => !n.isRead).length;

  const markReadMutation = useMutation({
    mutationFn: (id: string) => apiRequest("PATCH", `/api/contractor-notifications/${id}/read`, {}),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/contractor-notifications"] }),
  });

  const markAllReadMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/contractor-notifications/mark-all-read", {}),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/contractor-notifications"] }),
  });

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  const recent = notifications.slice(0, 12);

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen(v => !v)}
        className="relative h-8 w-8 flex items-center justify-center rounded-md hover:bg-muted transition-colors"
        data-testid="btn-notification-bell"
        title="Notifications"
      >
        <Bell className="h-4 w-4" />
        {unreadCount > 0 && (
          <span className="absolute -top-0.5 -right-0.5 h-4 min-w-4 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center px-0.5" data-testid="notification-unread-count">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-1 w-80 bg-background border rounded-lg shadow-lg z-50" data-testid="notification-dropdown">
          <div className="flex items-center justify-between px-3 py-2 border-b">
            <span className="text-sm font-semibold">Notifications</span>
            <div className="flex items-center gap-1">
              {unreadCount > 0 && (
                <button
                  onClick={() => markAllReadMutation.mutate()}
                  disabled={markAllReadMutation.isPending}
                  className="text-xs text-primary hover:underline disabled:opacity-50"
                  data-testid="btn-mark-all-read"
                >
                  Mark all read
                </button>
              )}
              <button
                onClick={() => { setOpen(false); onNavigate("messages"); }}
                className="text-xs text-muted-foreground hover:text-foreground ml-2"
                data-testid="btn-view-all-notifications"
              >
                View all
              </button>
            </div>
          </div>

          <ScrollArea className="max-h-96">
            {recent.length === 0 ? (
              <div className="py-8 text-center">
                <BellOff className="h-8 w-8 mx-auto mb-2 text-muted-foreground/40" />
                <p className="text-sm text-muted-foreground">No notifications yet</p>
              </div>
            ) : (
              <div>
                {recent.map(n => {
                  const Icon = getNotificationIcon(n.notificationType);
                  const color = getNotificationColor(n.notificationType);
                  return (
                    <div
                      key={n.id}
                      className={cn(
                        "flex items-start gap-2.5 px-3 py-2.5 hover:bg-muted/40 cursor-pointer border-b last:border-b-0 transition-colors",
                        !n.isRead && "bg-primary/5"
                      )}
                      onClick={() => {
                        if (!n.isRead) markReadMutation.mutate(n.id);
                        if (n.actionUrl) {
                          const url = new URL(n.actionUrl, window.location.href);
                          const section = url.searchParams.get("section") as HubSection | null;
                          const entityId = url.searchParams.get("id") || n.entityId || undefined;
                          if (section) onNavigate(section, entityId);
                        }
                        setOpen(false);
                      }}
                      data-testid={`notification-item-${n.id}`}
                    >
                      <div className={cn("mt-0.5 h-6 w-6 shrink-0 rounded-full flex items-center justify-center", color.replace("text-", "bg-").replace("600", "100").replace("muted-foreground", "muted"))}>
                        <Icon className={cn("h-3.5 w-3.5", color)} />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className={cn("text-xs font-medium leading-tight", !n.isRead && "font-semibold")}>{n.title}</p>
                        {n.body && <p className="text-xs text-muted-foreground mt-0.5 truncate">{n.body}</p>}
                        <p className="text-[10px] text-muted-foreground mt-0.5">{fmtRelativeTime(n.createdAt)}</p>
                      </div>
                      {!n.isRead && <span className="h-2 w-2 rounded-full bg-primary shrink-0 mt-1.5" />}
                    </div>
                  );
                })}
              </div>
            )}
          </ScrollArea>
        </div>
      )}
    </div>
  );
}

// ─── Status Helpers ───────────────────────────────────────────────────────────

const PROPOSAL_STATUS_CONFIG: Record<string, { label: string; color: string; bg: string }> = {
  draft:                 { label: "Draft",                color: "text-gray-600",   bg: "bg-gray-100 dark:bg-gray-800" },
  internal_review:       { label: "Internal Review",      color: "text-blue-600",   bg: "bg-blue-50 dark:bg-blue-950/30" },
  sent:                  { label: "Sent",                 color: "text-indigo-600", bg: "bg-indigo-50 dark:bg-indigo-950/30" },
  viewed:                { label: "Viewed",               color: "text-purple-600", bg: "bg-purple-50 dark:bg-purple-950/30" },
  revision_requested:    { label: "Revision Needed",      color: "text-orange-600", bg: "bg-orange-50 dark:bg-orange-950/30" },
  submitted:             { label: "Under Review",          color: "text-blue-600",   bg: "bg-blue-50 dark:bg-blue-950/30" },
  countered:             { label: "Countered",            color: "text-amber-600",  bg: "bg-amber-50 dark:bg-amber-950/30" },
  negotiated:            { label: "Negotiated",           color: "text-teal-600",   bg: "bg-teal-50 dark:bg-teal-950/30" },
  approved:              { label: "Approved",             color: "text-green-600",  bg: "bg-green-50 dark:bg-green-950/30" },
  out_for_signature:     { label: "Out for Signature",    color: "text-violet-700", bg: "bg-violet-50 dark:bg-violet-950/30" },
  signed:                { label: "Signed",               color: "text-emerald-700",bg: "bg-emerald-50 dark:bg-emerald-950/30" },
  converted_to_contract: { label: "Contract Created",   color: "text-emerald-700",bg: "bg-emerald-50 dark:bg-emerald-950/30" },
  declined:              { label: "Declined",             color: "text-red-600",    bg: "bg-red-50 dark:bg-red-950/30" },
  rejected:              { label: "Rejected",             color: "text-red-600",    bg: "bg-red-50 dark:bg-red-950/30" },
  expired:               { label: "Expired",              color: "text-yellow-600", bg: "bg-yellow-50 dark:bg-yellow-950/30" },
  superseded:            { label: "Superseded",           color: "text-gray-500",   bg: "bg-gray-50 dark:bg-gray-900/30" },
};

const INVOICE_STATUS_CONFIG: Record<string, { label: string; color: string; bg: string }> = {
  draft:            { label: "Draft",           color: "text-gray-600",   bg: "bg-gray-100 dark:bg-gray-800" },
  pending_approval: { label: "Pending Approval",color: "text-yellow-600", bg: "bg-yellow-50 dark:bg-yellow-950/30" },
  submitted:        { label: "Submitted",       color: "text-blue-600",   bg: "bg-blue-50 dark:bg-blue-950/30" },
  under_review:     { label: "Under Review",    color: "text-indigo-600", bg: "bg-indigo-50 dark:bg-indigo-950/30" },
  needs_correction: { label: "Needs Correction",color: "text-orange-700", bg: "bg-orange-50 dark:bg-orange-950/30" },
  approved:         { label: "Approved",        color: "text-teal-700",   bg: "bg-teal-50 dark:bg-teal-950/30" },
  rejected:         { label: "Rejected",        color: "text-red-700",    bg: "bg-red-50 dark:bg-red-950/30" },
  sent:             { label: "Sent",            color: "text-indigo-600", bg: "bg-indigo-50 dark:bg-indigo-950/30" },
  viewed:           { label: "Viewed",          color: "text-purple-600", bg: "bg-purple-50 dark:bg-purple-950/30" },
  disputed:         { label: "Disputed",        color: "text-rose-700",   bg: "bg-rose-50 dark:bg-rose-950/30" },
  partially_paid:   { label: "Partial",         color: "text-orange-600", bg: "bg-orange-50 dark:bg-orange-950/30" },
  paid:             { label: "Paid",            color: "text-green-600",  bg: "bg-green-50 dark:bg-green-950/30" },
  overdue:          { label: "Overdue",         color: "text-red-600",    bg: "bg-red-50 dark:bg-red-950/30" },
  closed:           { label: "Closed",          color: "text-gray-500",   bg: "bg-gray-50 dark:bg-gray-900/30" },
  void:               { label: "Void",             color: "text-gray-400",  bg: "bg-gray-50 dark:bg-gray-900/30" },
  voided:             { label: "Voided",           color: "text-gray-400",  bg: "bg-gray-50 dark:bg-gray-900/30" },
  cancelled:          { label: "Cancelled",        color: "text-gray-400",  bg: "bg-gray-50 dark:bg-gray-900/30" },
  rejected_duplicate: { label: "Dup: Rejected",    color: "text-red-500",   bg: "bg-red-50 dark:bg-red-950/30" },
  voided_duplicate:   { label: "Dup: Voided",      color: "text-gray-400",  bg: "bg-gray-50 dark:bg-gray-900/30" },
};

const CONTRACT_STATUS_CONFIG: Record<string, { label: string; color: string; bg: string }> = {
  draft:            { label: "Draft",            color: "text-gray-600",   bg: "bg-gray-100 dark:bg-gray-800" },
  pending:          { label: "Pending",          color: "text-blue-600",   bg: "bg-blue-50 dark:bg-blue-950/30" },
  sent:             { label: "Sent",             color: "text-indigo-600", bg: "bg-indigo-50 dark:bg-indigo-950/30" },
  partially_signed: { label: "Partially Signed", color: "text-amber-700",  bg: "bg-amber-50 dark:bg-amber-950/30" },
  fully_signed:     { label: "Fully Signed",     color: "text-teal-700",   bg: "bg-teal-50 dark:bg-teal-950/30" },
  active:           { label: "Active",           color: "text-green-600",  bg: "bg-green-50 dark:bg-green-950/30" },
  expiring_soon:    { label: "Expiring Soon",    color: "text-orange-600", bg: "bg-orange-50 dark:bg-orange-950/30" },
  renegotiation:    { label: "Renegotiation",    color: "text-violet-600", bg: "bg-violet-50 dark:bg-violet-950/30" },
  completed:        { label: "Completed",        color: "text-purple-600", bg: "bg-purple-50 dark:bg-purple-950/30" },
  cancelled:        { label: "Cancelled",        color: "text-red-600",    bg: "bg-red-50 dark:bg-red-950/30" },
  expired:          { label: "Expired",          color: "text-yellow-600", bg: "bg-yellow-50 dark:bg-yellow-950/30" },
  superseded:       { label: "Superseded",       color: "text-gray-500",   bg: "bg-gray-50 dark:bg-gray-900/30" },
  terminated:       { label: "Terminated",       color: "text-red-700",    bg: "bg-red-50 dark:bg-red-950/30" },
  void:             { label: "Void",             color: "text-gray-400",   bg: "bg-gray-50 dark:bg-gray-900/30" },
};

function ProposalBadge({ status }: { status: string }) {
  const cfg = PROPOSAL_STATUS_CONFIG[status] || { label: status, color: "text-gray-600", bg: "bg-gray-100" };
  return <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${cfg.color} ${cfg.bg}`}>{cfg.label}</span>;
}

function EmailStatusBadge({ notes }: { notes?: string | null }) {
  if (notes?.startsWith("Email sent to")) {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium text-green-700 bg-green-50 dark:bg-green-950/30" data-testid="badge-email-delivered">
        <Mail className="h-3 w-3" /> Email delivered
      </span>
    );
  }
  if (notes?.startsWith("Email delivery failed")) {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium text-red-700 bg-red-50 dark:bg-red-950/30" data-testid="badge-email-failed">
        <XCircle className="h-3 w-3" /> Email failed
      </span>
    );
  }
  if (notes?.startsWith("No client email")) {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium text-gray-500 bg-gray-100 dark:bg-gray-800" data-testid="badge-email-no-address">
        <Mail className="h-3 w-3" /> No email on file
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium text-gray-400 bg-gray-50 dark:bg-gray-900/30" data-testid="badge-email-unknown">
      <Mail className="h-3 w-3" /> Email status unknown
    </span>
  );
}

function InvoiceBadge({ status }: { status: string }) {
  const cfg = INVOICE_STATUS_CONFIG[status] || { label: status, color: "text-gray-600", bg: "bg-gray-100" };
  return <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${cfg.color} ${cfg.bg}`}>{cfg.label}</span>;
}

function ContractBadge({ status }: { status: string }) {
  const cfg = CONTRACT_STATUS_CONFIG[status] || { label: status, color: "text-gray-600", bg: "bg-gray-100" };
  return <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${cfg.color} ${cfg.bg}`}>{cfg.label}</span>;
}

function fmt(n: string | number | undefined | null) {
  if (n == null || n === "") return "—";
  return `$${parseFloat(String(n)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function snakeToCamel(obj: any): any {
  if (Array.isArray(obj)) return obj.map(snakeToCamel);
  if (obj !== null && typeof obj === "object") {
    return Object.fromEntries(
      Object.entries(obj).map(([k, v]) => [
        k.replace(/_([a-z])/g, (_: string, c: string) => c.toUpperCase()),
        v
      ])
    );
  }
  return obj;
}

const EVENT_TYPE_LABELS: Record<string, string> = {
  client_message: "Client Message",
  admin_reply: "Admin Reply",
  email_resent: "Email Resent",
  approved: "Approved",
  rejected: "Rejected",
  submitted: "Submitted",
  revision_requested: "Revision Requested",
  created: "Created",
  updated: "Updated",
  viewed: "Viewed",
  downloaded: "Downloaded",
  signed: "Signed",
  activated: "Activated",
  voided: "Voided",
  archived: "Archived",
};

function normalizeEventType(type: string | null | undefined): string {
  if (!type) return "Event";
  return EVENT_TYPE_LABELS[type] || type.replace(/_/g, " ");
}

function fmtDate(s?: string | null) {
  if (!s) return "—";
  return new Date(s).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

// ─── Dashboard Stats ──────────────────────────────────────────────────────────

function DashboardSection({ proposals, invoices, contracts, isAdmin, onNavigate, expiryWarningDays }: {
  proposals: Proposal[]; invoices: Invoice[]; contracts: Contract[];
  isAdmin: boolean; onNavigate: (s: HubSection, entityId?: string, statusFilter?: string) => void;
  expiryWarningDays: number;
}) {
  const { data: reminders = [] } = useQuery<ContractorReminder[]>({
    queryKey: ["/api/contractor-reminders", "pending"],
    queryFn: async () => {
      const r = await fetch("/api/contractor-reminders?status=pending", { credentials: "include" });
      return r.ok ? r.json() : [];
    },
    select: (data: any) => snakeToCamel(data) as ContractorReminder[],
  });
  const dismissReminderMutation = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/contractor-reminders/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/contractor-reminders"] }),
  });
  const activeReminders = reminders.filter(r => r.status === "pending");

  const awaitingApproval = proposals.filter(p => ["submitted", "sent", "viewed"].includes(p.status));
  const submittedProposals = proposals.filter(p => p.status === "submitted");
  const revisionNeeded = proposals.filter(p => p.status === "revision_requested");
  const approvedProposals = proposals.filter(p => p.status === "approved");
  const activeContracts = contracts.filter(c => c.status === "active");
  const overdueInvoices = invoices.filter(i => {
    if (["paid", "voided", "voided_duplicate", "rejected_duplicate", "rejected"].includes(i.status)) return false;
    return i.dueDate && new Date(i.dueDate) < new Date();
  });
  const nowMs = Date.now();
  const expiringContracts = contracts.filter((c: any) => {
    const end = c.endDate ?? c.end_date;
    if (!end) return false;
    if (!["active", "fully_signed", "expiring_soon"].includes(c.status)) return false;
    const daysLeft = Math.round((new Date(end).getTime() - nowMs) / 86400000);
    return daysLeft >= 0 && daysLeft <= expiryWarningDays;
  });
  const totalOutstanding = invoices
    .filter(i => !["paid", "voided", "voided_duplicate", "rejected_duplicate", "rejected"].includes(i.status))
    .reduce((s, i) => s + parseFloat(i.balanceDue ?? i.amount ?? "0"), 0);
  const totalEarned = invoices
    .filter(i => i.status === "paid")
    .reduce((s, i) => s + parseFloat(i.amountPaid ?? i.amount ?? "0"), 0);

  const stats = [
    {
      label: isAdmin ? "Proposals Awaiting Review" : "Awaiting Approval",
      value: awaitingApproval.length,
      icon: Clock, color: "text-blue-600", bg: "bg-blue-50 dark:bg-blue-950/20",
      section: "proposals" as HubSection,
    },
    {
      label: "Active Contracts",
      value: activeContracts.length,
      icon: FileSignature, color: "text-purple-600", bg: "bg-purple-50 dark:bg-purple-950/20",
      section: "contracts" as HubSection,
    },
    {
      label: "Overdue Invoices",
      value: overdueInvoices.length,
      icon: AlertTriangle, color: "text-red-600", bg: "bg-red-50 dark:bg-red-950/20",
      section: "invoices" as HubSection,
    },
    {
      label: "Outstanding Balance",
      value: fmt(totalOutstanding),
      icon: DollarSign, color: "text-orange-600", bg: "bg-orange-50 dark:bg-orange-950/20",
      section: "invoices" as HubSection,
    },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold mb-1">{isAdmin ? "Contractor Hub Overview" : "My Hub"}</h2>
        <p className="text-sm text-muted-foreground">
          {isAdmin ? "Monitor contractor proposals, contracts, and payments" : "Manage your proposals, contracts, and invoices"}
        </p>
      </div>

      {isAdmin && (
        <Card className="border-primary/20" data-testid="card-admin-summary">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <AlertCircle className="h-4 w-4 text-primary" />
              Admin Summary — Action Items
            </CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
            <button
              type="button"
              onClick={() => onNavigate("proposals", undefined, "submitted")}
              className="text-left p-3 rounded-lg border bg-blue-50 dark:bg-blue-950/20 hover:bg-blue-100 dark:hover:bg-blue-950/40 transition-colors"
              data-testid="btn-admin-summary-proposals"
            >
              <div className="flex items-center gap-2 mb-1">
                <FileText className="h-4 w-4 text-blue-600" />
                <p className="text-xs text-muted-foreground">Proposals awaiting review</p>
              </div>
              <p className="text-2xl font-bold text-blue-600" data-testid="text-admin-summary-proposals-count">{submittedProposals.length}</p>
              <p className="text-xs text-muted-foreground mt-0.5">{submittedProposals.length === 1 ? "submission" : "submissions"} pending</p>
            </button>

            <button
              type="button"
              onClick={() => onNavigate("invoices", undefined, "overdue")}
              className="text-left p-3 rounded-lg border bg-red-50 dark:bg-red-950/20 hover:bg-red-100 dark:hover:bg-red-950/40 transition-colors"
              data-testid="btn-admin-summary-invoices"
            >
              <div className="flex items-center gap-2 mb-1">
                <AlertTriangle className="h-4 w-4 text-red-600" />
                <p className="text-xs text-muted-foreground">Overdue invoices</p>
              </div>
              <p className="text-2xl font-bold text-red-600" data-testid="text-admin-summary-invoices-count">{overdueInvoices.length}</p>
              <p className="text-xs text-muted-foreground mt-0.5">past due date</p>
            </button>

            <button
              type="button"
              onClick={() => onNavigate("contracts", undefined, "expiring")}
              className="text-left p-3 rounded-lg border bg-orange-50 dark:bg-orange-950/20 hover:bg-orange-100 dark:hover:bg-orange-950/40 transition-colors"
              data-testid="btn-admin-summary-contracts"
            >
              <div className="flex items-center gap-2 mb-1">
                <Clock className="h-4 w-4 text-orange-600" />
                <p className="text-xs text-muted-foreground">Contracts expiring soon</p>
              </div>
              <p className="text-2xl font-bold text-orange-600" data-testid="text-admin-summary-contracts-count">{expiringContracts.length}</p>
              <p className="text-xs text-muted-foreground mt-0.5">within {expiryWarningDays} day{expiryWarningDays !== 1 ? "s" : ""}</p>
            </button>
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {stats.map(s => (
          <Card key={s.label} className={`${s.bg} border-0 cursor-pointer hover:opacity-80 transition-opacity`} onClick={() => onNavigate(s.section)}>
            <CardContent className="p-4 flex items-center gap-3">
              <div className={`h-10 w-10 rounded-lg flex items-center justify-center ${s.bg}`}>
                <s.icon className={`h-5 w-5 ${s.color}`} />
              </div>
              <div>
                <p className={`text-xl font-bold ${s.color}`}>{s.value}</p>
                <p className="text-xs text-muted-foreground leading-tight">{s.label}</p>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Recent Proposals */}
        <Card>
          <CardHeader className="pb-2 flex-row items-center justify-between">
            <CardTitle className="text-sm font-medium">Recent Proposals</CardTitle>
            <Button size="sm" variant="ghost" className="text-xs h-7" onClick={() => onNavigate("proposals")} data-testid="btn-view-all-proposals">
              View all <ChevronRight className="h-3 w-3 ml-0.5" />
            </Button>
          </CardHeader>
          <CardContent className="space-y-2">
            {proposals.slice(0, 4).map(p => (
              <div key={p.id} className="flex items-center justify-between py-1">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium truncate">{p.title || p.proposalNumber}</p>
                  <p className="text-xs text-muted-foreground">{fmtDate(p.issueDate)} · {fmt(p.amount)}</p>
                </div>
                <ProposalBadge status={p.status} />
              </div>
            ))}
            {proposals.length === 0 && (
              <p className="text-center text-muted-foreground text-sm py-4">No proposals yet</p>
            )}
          </CardContent>
        </Card>

        {/* Recent Invoices */}
        <Card>
          <CardHeader className="pb-2 flex-row items-center justify-between">
            <CardTitle className="text-sm font-medium">Recent Invoices</CardTitle>
            <Button size="sm" variant="ghost" className="text-xs h-7" onClick={() => onNavigate("invoices")} data-testid="btn-view-all-invoices">
              View all <ChevronRight className="h-3 w-3 ml-0.5" />
            </Button>
          </CardHeader>
          <CardContent className="space-y-2">
            {invoices.slice(0, 4).map(inv => {
              const isOverdue = !["paid", "voided", "voided_duplicate", "rejected_duplicate", "rejected"].includes(inv.status) && inv.dueDate && new Date(inv.dueDate) < new Date();
              return (
                <div key={inv.id} className="flex items-center justify-between py-1">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate">Invoice #{inv.invoiceNumber || inv.id.slice(0, 8)}</p>
                    <p className="text-xs text-muted-foreground">Due {fmtDate(inv.dueDate)} · {fmt(inv.amount)}</p>
                  </div>
                  <InvoiceBadge status={isOverdue ? "overdue" : inv.status} />
                </div>
              );
            })}
            {invoices.length === 0 && (
              <p className="text-center text-muted-foreground text-sm py-4">No invoices yet</p>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Needs Attention — reminders + action items */}
      {(activeReminders.length > 0 || revisionNeeded.length > 0 || awaitingApproval.length > 0) && (
        <Card className="border-amber-200 bg-amber-50 dark:bg-amber-950/20">
          <CardContent className="p-4">
            <div className="flex items-center gap-2 mb-3">
              <AlertCircle className="h-4 w-4 text-amber-600" />
              <p className="text-sm font-semibold text-amber-700">Needs Attention</p>
              {activeReminders.length > 0 && (
                <span className="ml-auto text-xs text-amber-600 font-medium">{activeReminders.length} reminder{activeReminders.length !== 1 ? "s" : ""}</span>
              )}
            </div>
            <div className="space-y-2">
              {revisionNeeded.length > 0 && (
                <div className="flex items-center justify-between">
                  <p className="text-sm text-amber-700">{revisionNeeded.length} proposal{revisionNeeded.length !== 1 ? "s" : ""} need{revisionNeeded.length === 1 ? "s" : ""} revision</p>
                  <Button size="sm" variant="outline" className="h-7 text-xs border-amber-300" onClick={() => onNavigate("proposals")} data-testid="btn-action-revisions">Review</Button>
                </div>
              )}
              {isAdmin && awaitingApproval.length > 0 && (
                <div className="flex items-center justify-between">
                  <p className="text-sm text-amber-700">{awaitingApproval.length} proposal{awaitingApproval.length !== 1 ? "s" : ""} awaiting your review</p>
                  <Button size="sm" variant="outline" className="h-7 text-xs border-amber-300" onClick={() => onNavigate("proposals")} data-testid="btn-action-review">Review</Button>
                </div>
              )}
              {activeReminders.slice(0, 5).map(r => (
                <div key={r.id} className="flex items-center justify-between gap-2 py-1 border-t border-amber-200 first:border-t-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <Clock className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                    <div className="min-w-0">
                      <p className="text-sm text-amber-800 font-medium truncate">{r.title}</p>
                      {r.notes && <p className="text-xs text-amber-600 truncate">{r.notes}</p>}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {r.entityType === "contract" && (
                      <Button size="sm" variant="ghost" className="h-6 text-xs text-amber-700 px-1.5" onClick={() => onNavigate("contracts", r.entityId || undefined)} data-testid={`btn-reminder-view-${r.id}`}>View</Button>
                    )}
                    {r.entityType === "invoice" && (
                      <Button size="sm" variant="ghost" className="h-6 text-xs text-amber-700 px-1.5" onClick={() => onNavigate("invoices", r.entityId || undefined)} data-testid={`btn-reminder-view-${r.id}`}>View</Button>
                    )}
                    {r.entityType === "proposal" && (
                      <Button size="sm" variant="ghost" className="h-6 text-xs text-amber-700 px-1.5" onClick={() => onNavigate("proposals", r.entityId || undefined)} data-testid={`btn-reminder-view-${r.id}`}>View</Button>
                    )}
                    <button
                      onClick={() => dismissReminderMutation.mutate(r.id)}
                      className="h-5 w-5 flex items-center justify-center text-amber-500 hover:text-amber-700"
                      title="Dismiss"
                      data-testid={`btn-dismiss-reminder-${r.id}`}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Summary row */}
      <div className="grid grid-cols-2 gap-4 text-center">
        <Card>
          <CardContent className="p-4">
            <p className="text-2xl font-bold text-green-600">{fmt(totalEarned)}</p>
            <p className="text-xs text-muted-foreground mt-1">Total Earned (Paid)</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-2xl font-bold text-primary">{approvedProposals.length}</p>
            <p className="text-xs text-muted-foreground mt-1">Approved Proposals</p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

// ─── Convert to Contract Dialog ───────────────────────────────────────────────

function ConvertToContractDialog({
  open, onClose, proposal, onSuccess
}: { open: boolean; onClose: () => void; proposal: Proposal; onSuccess: () => void }) {
  const { toast } = useToast();
  const [title, setTitle] = useState(proposal.title || "Service Contract");
  const [scopeOfWork, setScopeOfWork] = useState(proposal.scopeOfWork || "");
  const [paymentTerms, setPaymentTerms] = useState(proposal.paymentTerms || "");
  const [totalValue, setTotalValue] = useState(proposal.amount || "");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [contractType, setContractType] = useState("service");
  const [specialTerms, setSpecialTerms] = useState("");

  const mutation = useMutation({
    mutationFn: () => apiRequest("POST", `/api/contractor-proposals/${proposal.id}/convert-to-contract`, {
      title, scopeOfWork, paymentTerms,
      totalValue: totalValue || undefined,
      startDate: startDate || undefined,
      endDate: endDate || undefined,
      contractType, specialTerms: specialTerms || undefined,
    }),
    onSuccess: () => onSuccess(),
    onError: (e: any) => toast({ title: e?.message || "Failed to convert", variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={v => !v && onClose()}>
      <DialogContent className="max-w-lg" data-testid="dialog-convert-to-contract">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileSignature className="h-5 w-5 text-emerald-600" /> Convert to Contract
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className="p-3 bg-emerald-50 dark:bg-emerald-950/30 rounded-lg text-sm text-emerald-700 dark:text-emerald-400">
            Review and adjust the contract details below. The approved proposal values are pre-filled.
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ctc-title">Contract Title</Label>
            <Input id="ctc-title" value={title} onChange={e => setTitle(e.target.value)} placeholder="Service Contract" data-testid="input-ctc-title" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="ctc-type">Contract Type</Label>
              <Select value={contractType} onValueChange={setContractType}>
                <SelectTrigger id="ctc-type" data-testid="select-ctc-type"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="service">Service</SelectItem>
                  <SelectItem value="project">Project</SelectItem>
                  <SelectItem value="retainer">Retainer</SelectItem>
                  <SelectItem value="milestone">Milestone</SelectItem>
                  <SelectItem value="trade">Trade/Non-Cash</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ctc-value">Total Value ($)</Label>
              <Input id="ctc-value" type="number" value={totalValue} onChange={e => setTotalValue(e.target.value)} placeholder="0.00" data-testid="input-ctc-value" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="ctc-start">Start Date</Label>
              <Input id="ctc-start" type="date" value={startDate} onChange={e => setStartDate(e.target.value)} data-testid="input-ctc-start-date" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ctc-end">End Date</Label>
              <Input id="ctc-end" type="date" value={endDate} onChange={e => setEndDate(e.target.value)} data-testid="input-ctc-end-date" />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ctc-scope">Scope of Work</Label>
            <Textarea id="ctc-scope" value={scopeOfWork} onChange={e => setScopeOfWork(e.target.value)} rows={3} placeholder="Describe the scope of work..." data-testid="textarea-ctc-scope" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ctc-terms">Payment Terms</Label>
            <Input id="ctc-terms" value={paymentTerms} onChange={e => setPaymentTerms(e.target.value)} placeholder="e.g. Net 30" data-testid="input-ctc-payment-terms" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ctc-special">Special Terms / Notes</Label>
            <Textarea id="ctc-special" value={specialTerms} onChange={e => setSpecialTerms(e.target.value)} rows={2} placeholder="Any special clauses or conditions..." data-testid="textarea-ctc-special-terms" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={mutation.isPending}>Cancel</Button>
          <Button className="bg-emerald-600 hover:bg-emerald-700 text-white" onClick={() => mutation.mutate()} disabled={mutation.isPending || !title.trim()} data-testid="btn-confirm-convert-to-contract">
            {mutation.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <FileSignature className="h-4 w-4 mr-1" />}
            Create Contract (Draft)
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Proposal Detail Panel ─────────────────────────────────────────────────────

function ProposalDetailPanel({
  proposal, onClose, isAdmin, onEdit, onRefresh
}: {
  proposal: Proposal; onClose: () => void; isAdmin: boolean;
  onEdit: () => void; onRefresh: () => void;
}) {
  const { toast } = useToast();
  const [tab, setTab] = useState(() => localStorage.getItem("paylink.contractorHub.proposalDetailTab") || "overview");
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [revisionOpen, setRevisionOpen] = useState(false);
  const [revisionNotes, setRevisionNotes] = useState("");
  const [counterOpen, setCounterOpen] = useState(false);
  const [counterAmount, setCounterAmount] = useState("");
  const [counterHours, setCounterHours] = useState("");
  const [counterTerms, setCounterTerms] = useState("");
  const [counterTradeTerms, setCounterTradeTerms] = useState("");
  const [counterNotes, setCounterNotes] = useState("");
  const [commentText, setCommentText] = useState("");
  const [convertToContractOpen, setConvertToContractOpen] = useState(false);
  const [showSendDialog, setShowSendDialog] = useState(false);
  const [sendEmailDraft, setSendEmailDraft] = useState("");

  const { data: lineItems = [] } = useQuery<LineItem[]>({
    queryKey: ["/api/contractor-proposals", proposal.id, "line-items"],
    queryFn: async () => {
      const r = await fetch(`/api/contractor-proposals/${proposal.id}/line-items`, { credentials: "include" });
      return r.ok ? r.json() : [];
    },
    select: (data: any) => snakeToCamel(data) as LineItem[],
  });

  const { data: events = [], refetch: refetchEvents } = useQuery<ProposalEvent[]>({
    queryKey: ["/api/contractor-proposals", proposal.id, "events"],
    queryFn: async () => {
      const r = await fetch(`/api/contractor-proposals/${proposal.id}/events`, { credentials: "include" });
      return r.ok ? r.json() : [];
    },
    select: (data: any) => snakeToCamel(data) as ProposalEvent[],
  });

  const { data: attachments = [] } = useQuery<any[]>({
    queryKey: ["/api/contractor-proposals", proposal.id, "attachments"],
    queryFn: async () => {
      const r = await fetch(`/api/contractor-proposals/${proposal.id}/attachments`, { credentials: "include" });
      return r.ok ? r.json() : [];
    },
  });

  const { data: versions = [] } = useQuery<ProposalVersion[]>({
    queryKey: ["/api/contractor-proposals", proposal.id, "versions"],
    queryFn: async () => {
      const r = await fetch(`/api/contractor-proposals/${proposal.id}/versions`, { credentials: "include" });
      if (!r.ok) return [];
      const rows: any[] = await r.json();
      return rows.map(row => ({
        id: row.id,
        proposalId: row.proposal_id,
        version: row.version,
        changeNotes: row.change_notes,
        createdAt: row.created_at,
        createdByUserId: row.created_by_user_id,
        snapshotJson: (() => {
          try {
            const parsed = typeof row.snapshot_json === "string" ? JSON.parse(row.snapshot_json) : row.snapshot_json;
            return parsed?.proposal ?? parsed ?? {};
          } catch { return {}; }
        })(),
      }));
    },
  });

  const { data: negotiations = [] } = useQuery<Negotiation[]>({
    queryKey: ["/api/contractor-proposals", proposal.id, "negotiations"],
    queryFn: async () => {
      const r = await fetch(`/api/contractor-proposals/${proposal.id}/negotiations`, { credentials: "include" });
      if (!r.ok) return [];
      const rows: Record<string, unknown>[] = await r.json();
      return rows.map(row => ({
        id: row.id as string,
        proposalId: row.proposal_id as string,
        direction: row.direction as Negotiation["direction"],
        status: row.status as Negotiation["status"],
        proposedAmount: row.proposed_amount as string | undefined,
        proposedHours: row.proposed_hours as string | undefined,
        proposedTerms: row.proposed_terms as string | undefined,
        proposedTradeTerms: row.proposed_trade_terms as string | undefined,
        counterNotes: row.counter_notes as string | undefined,
        responseNotes: row.response_notes as string | undefined,
        respondedAt: row.responded_at as string | undefined,
        createdAt: row.created_at as string,
        initiatedByUserId: row.initiated_by_user_id as string | undefined,
        initiatedByWorkerId: row.initiated_by_worker_id as string | undefined,
      }));
    },
  });

  const [selectedVersion, setSelectedVersion] = useState<ProposalVersion | null>(null);

  const latestCounter = negotiations.filter(n => n.status === "pending" && n.direction === "company_to_contractor").slice(-1)[0];

  const actionMutation = useMutation({
    mutationFn: async ({ action, body }: { action: string; body?: any }) =>
      (await apiRequest("POST", `/api/contractor-proposals/${proposal.id}/${action}`, body || {})).json().catch(() => null),
    onSuccess: (data: any, vars) => {
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals"] });
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-contracts"] });
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-invoices"] });
      refetchEvents();
      setRejectOpen(false); setRevisionOpen(false); setCounterOpen(false);
      setCommentText("");
      toast(vars.action === "accept" ? approvalToast(data) : { title:
        vars.action === "reject" ? "Proposal rejected" :
        vars.action === "request-revision" ? "Revision requested" :
        vars.action === "counter" ? "Counter offer sent" :
        vars.action === "counteroffer" ? "Counter offer sent" :
        vars.action === "accept-counteroffer" ? "Counter offer accepted" :
        vars.action === "reject-counteroffer" ? "Counter offer rejected" :
        vars.action === "submit" ? "Proposal submitted" :
        vars.action === "submit-revision" ? "Revision submitted" :
        vars.action === "send" ? "Proposal marked as sent" :
        vars.action === "request-signature" ? "Signature request sent" :
        "Done"
      });
      onRefresh();
    },
    onError: (e: any) => toast({ title: e?.message || "Action failed", variant: "destructive" }),
  });

  const repairContractMutation = useMutation({
    mutationFn: async () => (await apiRequest("POST", `/api/contractor-proposals/${proposal.id}/repair-contract`, {})).json(),
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals"] });
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-contracts"] });
      refetchEvents();
      toast({ title: data?.contractPhase?.sent ? "Contract sent for signature" : data?.repaired ? "Missing contract created" : "Proposal linked to its contract", description: data?.contractPhase && !data.contractPhase.sent ? data.contractPhase.message : undefined });
      onRefresh();
    },
    onError: (e: any) => toast({ title: e?.message || "Failed to repair contract", variant: "destructive" }),
  });

  const revisionMutation = useMutation({
    mutationFn: () => apiRequest("POST", `/api/contractor-proposals/${proposal.id}/create-revision`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals"] });
      toast({ title: "New revision created" });
      onClose();
    },
    onError: (e: any) => toast({ title: e?.message || "Failed", variant: "destructive" }),
  });

  const retryEmailMutation = useMutation({
    mutationFn: () => apiRequest("POST", `/api/contractor-proposals/${proposal.id}/resend-email`, {}),
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals"] });
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals", proposal.id, "events"] });
      if (data?.emailStatus === "sent") {
        toast({ title: "Email resent", description: "The client notification was delivered successfully." });
      } else if (data?.emailStatus === "failed") {
        toast({ title: "Retry failed", description: "Email delivery failed again. Check the client email address.", variant: "destructive" });
      } else {
        toast({ title: "No client email", description: "No client email is on file for this proposal.", variant: "destructive" });
      }
    },
    onError: (e: any) => toast({ title: e?.message || "Retry failed", variant: "destructive" }),
  });

  const [threadReplyText, setThreadReplyText] = useState("");
  const [threadReplyNotifyClient, setThreadReplyNotifyClient] = useState(true);
  const threadBottomRef = useRef<HTMLDivElement>(null);

  function scrollThreadToBottom() {
    setTimeout(() => threadBottomRef.current?.scrollIntoView({ behavior: "smooth" }), 50);
  }

  useEffect(() => {
    if (tab === "thread") {
      scrollThreadToBottom();
    }
  }, [tab, events]);

  const threadReplyMutation = useMutation({
    mutationFn: () => apiRequest("POST", `/api/contractor-proposals/${proposal.id}/reply`, {
      message: threadReplyText.trim(),
      notifyClient: threadReplyNotifyClient,
    }),
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals", proposal.id, "events"] });
      setThreadReplyText("");
      setThreadReplyNotifyClient(true);
      scrollThreadToBottom();
      if (data?.emailStatus === "sent") {
        toast({ title: "Reply sent", description: "Your reply was recorded and the client was notified by email." });
      } else if (data?.emailStatus === "failed") {
        toast({ title: "Reply recorded", description: "Reply saved, but the client email notification failed.", variant: "destructive" });
      } else {
        toast({ title: "Reply recorded", description: "Reply saved. No client email notification was sent." });
      }
    },
    onError: (e: any) => toast({ title: e?.message || "Failed to send reply", variant: "destructive" }),
  });

  const subtotal = lineItems.filter(i => i.selected).reduce((s, i) => s + parseFloat(i.lineTotal ?? "0"), 0);
  const tax = parseFloat(proposal.taxAmount ?? "0");
  const discount = parseFloat(proposal.discountAmount ?? "0");
  const total = subtotal + tax - discount;

  const isLocked = ["superseded", "archived", "converted_to_contract", "converted_to_invoice"].includes(proposal.status);
  const canEdit = !isLocked && (
    isAdmin
      ? !["superseded", "archived"].includes(proposal.status) &&
        !(proposal.contractorId && ["draft", "countered", "counteroffer_pending", "revision_requested"].includes(proposal.status))
      : ["draft", "revision_requested", "countered", "counteroffer_pending"].includes(proposal.status)
  );
  const canSubmit = !isAdmin && ["draft", "revision_requested", "countered", "counteroffer_pending"].includes(proposal.status);
  const canAdminAction = isAdmin && ["submitted", "sent", "viewed", "countered", "approved", "revision_requested", "under_review", "pending", "negotiation"].includes(proposal.status);
  const canNegotiate = isAdmin && proposal.status === "countered";
  const canMarkNegotiated = isAdmin && ["countered", "negotiated"].includes(proposal.status);
  const canConvertToContract = isAdmin && ["approved", "negotiated"].includes(proposal.status) && !proposal.convertedToContractId;
  const canRevise = !isAdmin && ["draft", "revision_requested", "countered"].includes(proposal.status);
  const canCreateRevision = isAdmin && ["approved", "sent", "viewed"].includes(proposal.status);
  const canMarkSent = isAdmin && ["draft", "internal_review", "submitted"].includes(proposal.status);
  const canRetryEmail = isAdmin && proposal.status === "sent" && !!proposal.lastSentEventNotes?.startsWith("Email delivery failed");
  const canAcceptCounteroffer = !isAdmin && proposal.status === "countered";
  const canRejectCounteroffer = !isAdmin && proposal.status === "countered";
  const finalizedProposalStatuses = ["approved", "accepted", "negotiated", "signed", "converted_to_contract"];
  const proposalContractId = proposal.convertedToContractId || proposal.workflowContractId || null;
  const isFinalizedProposal = finalizedProposalStatuses.includes(proposal.status);
  const canRepairMissingContract = isAdmin && isFinalizedProposal && !proposalContractId;

  function handleMarkSent() {
    setSendEmailDraft(proposal.clientEmail ?? "");
    setShowSendDialog(true);
  }

  async function confirmSend() {
    const persistedEmail = proposal.clientEmail ?? "";
    if (sendEmailDraft && sendEmailDraft !== persistedEmail) {
      try {
        await apiRequest("PATCH", `/api/contractor-proposals/${proposal.id}`, { clientEmail: sendEmailDraft });
        queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals"] });
      } catch (e: any) {
        toast({ title: "Failed to save email", description: e?.message || undefined, variant: "destructive" });
        return;
      }
    }
    setShowSendDialog(false);
    actionMutation.mutate({ action: "send" });
  }

  function handleTabChange(nextTab: string) {
    setTab(nextTab);
    localStorage.setItem("paylink.contractorHub.proposalDetailTab", nextTab);
  }

  return (
    <>
    <Dialog open={showSendDialog} onOpenChange={setShowSendDialog}>
      <DialogContent data-testid="dialog-mark-sent-detail">
        <DialogHeader>
          <DialogTitle>Mark Proposal as Sent</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className="space-y-3">
            {!sendEmailDraft && (
              <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-700 p-3 text-sm text-amber-800 dark:text-amber-300">
                <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                <span>No client email is set. The proposal status will be updated, but <strong>no notification email will be sent</strong> to the client.</span>
              </div>
            )}
            <div className="space-y-1">
              <Label className="text-sm">{sendEmailDraft ? "Client email" : "Add a client email (optional)"}</Label>
              <Input
                type="email"
                placeholder="client@example.com"
                value={sendEmailDraft}
                onChange={e => setSendEmailDraft(e.target.value)}
                data-testid="input-send-email-override-detail"
              />
              <p className="text-xs text-muted-foreground">{sendEmailDraft ? "Edit to update the client email before sending." : "If provided, it will be saved and a notification will be sent."}</p>
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setShowSendDialog(false)} data-testid="btn-cancel-mark-sent-detail">Cancel</Button>
          <Button onClick={confirmSend} disabled={actionMutation.isPending} data-testid="btn-confirm-mark-sent-detail">
            {actionMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
            Mark as Sent
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Sheet open onOpenChange={() => onClose()}>
      <SheetContent side="right" className="!w-screen !max-w-none p-0 flex flex-col overflow-hidden" data-testid="sheet-proposal-detail">
        <SheetHeader className="px-5 pt-4 pb-0 border-b shrink-0">
          {/* Row 1: title + meta */}
          <div className="flex items-start gap-3 pb-2">
            <div className="flex-1 min-w-0">
              <SheetTitle className="text-base leading-tight">{proposal.title || "Proposal Detail"}</SheetTitle>
              <div className="flex items-center gap-2 mt-1 flex-wrap">
                <span className="text-xs text-muted-foreground">{proposal.proposalNumber}</span>
                <ProposalBadge status={proposal.status} />
                {proposal.status === "sent" && <EmailStatusBadge notes={proposal.lastSentEventNotes} />}
                {canRetryEmail && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-5 px-2 text-xs shrink-0 border-amber-300 text-amber-700 hover:bg-amber-50 dark:border-amber-700 dark:text-amber-400"
                    onClick={() => retryEmailMutation.mutate()}
                    disabled={retryEmailMutation.isPending}
                    data-testid="btn-retry-email"
                  >
                    {retryEmailMutation.isPending
                      ? <Loader2 className="h-3 w-3 animate-spin" />
                      : <RefreshCw className="h-3 w-3 mr-1" />}
                    Retry
                  </Button>
                )}
                {proposal.isChangeOrder && <span className="text-xs bg-purple-100 text-purple-700 rounded px-1.5 py-0.5">Change Order</span>}
                {(proposal.version || 1) > 1 && <span className="text-xs text-muted-foreground">V{proposal.version}</span>}
              </div>
            </div>
          </div>
          {/* Row 2: action buttons — wrap onto more lines on a phone so every action (Submit included) stays visible */}
          {(isLocked || canEdit || canSubmit || canMarkSent || canAdminAction || canMarkNegotiated || canConvertToContract || canRepairMissingContract || (proposal.status === "approved" && isAdmin) || canCreateRevision || canAcceptCounteroffer) && (
            <div className="flex flex-wrap items-center gap-2 pb-3 pt-1" data-testid="proposal-detail-actions">
              {isLocked && (
                <span className="shrink-0 flex items-center gap-1 text-xs text-muted-foreground border rounded px-2 py-1" data-testid="label-locked-proposal">
                  <Lock className="h-3 w-3" /> {proposal.status === "superseded" ? "Superseded — view only" : "Locked — view only"}
                </span>
              )}
              {isAdmin && !isLocked && proposal.contractorId && ["draft", "countered", "counteroffer_pending", "revision_requested"].includes(proposal.status) && (
                <span className="shrink-0 flex items-center gap-1 text-xs text-amber-700 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 rounded px-2 py-1" data-testid="label-admin-view-only-contractor">
                  <Lock className="h-3 w-3" />
                  {proposal.status === "draft" ? "Draft with contractor — view only" :
                   proposal.status === "revision_requested" ? "Revision with contractor — view only" :
                   "Counteroffer pending contractor response — view only"}
                </span>
              )}
              {!isAdmin && proposal.status === "submitted" && (
                <span className="shrink-0 flex items-center gap-1 text-xs text-blue-700 bg-blue-50 dark:bg-blue-950/30 border border-blue-200 rounded px-2 py-1" data-testid="label-submitted-awaiting-review">
                  <Send className="h-3 w-3" /> Submitted — waiting for admin review
                </span>
              )}
              {canEdit && (
                <Button size="sm" variant="outline" className="shrink-0" onClick={onEdit} data-testid="btn-edit-from-detail">
                  <Edit className="h-3.5 w-3.5 mr-1" /> Edit
                </Button>
              )}
              {canSubmit && (
                <Button size="sm" className="shrink-0" onClick={() => actionMutation.mutate({ action: "submit" })} disabled={actionMutation.isPending} data-testid="btn-submit-from-detail">
                  <Send className="h-3.5 w-3.5 mr-1" /> Submit
                </Button>
              )}
              {canMarkSent && (
                <Button size="sm" variant="outline" className="shrink-0" onClick={handleMarkSent} disabled={actionMutation.isPending} data-testid="btn-mark-sent-from-detail">
                  <Send className="h-3.5 w-3.5 mr-1" /> Mark Sent
                </Button>
              )}
              {canAdminAction && (
                <>
                  <Button size="sm" className="shrink-0 bg-green-600 hover:bg-green-700 text-white" onClick={() => actionMutation.mutate({ action: "accept" })} disabled={actionMutation.isPending} data-testid="btn-approve-proposal">
                    <CheckCircle className="h-3.5 w-3.5 mr-1" /> Approve
                  </Button>
                  <Button size="sm" variant="outline" className="shrink-0 border-orange-300 text-orange-700" onClick={() => setRevisionOpen(true)} data-testid="btn-request-revision">
                    <RotateCcw className="h-3.5 w-3.5 mr-1" /> Request Revision
                  </Button>
                  <Button size="sm" variant="outline" className="shrink-0" onClick={() => setCounterOpen(true)} data-testid="btn-counter-offer">
                    <MessageCircle className="h-3.5 w-3.5 mr-1" /> Counter
                  </Button>
                  <Button size="sm" variant="destructive" className="shrink-0" onClick={() => setRejectOpen(true)} data-testid="btn-reject-proposal">
                    <XCircle className="h-3.5 w-3.5 mr-1" /> Reject
                  </Button>
                </>
              )}
              {canMarkNegotiated && (
                <Button size="sm" variant="outline" className="shrink-0 border-teal-300 text-teal-700" onClick={() => actionMutation.mutate({ action: "mark-negotiated" })} disabled={actionMutation.isPending} data-testid="btn-mark-negotiated">
                  <CheckCheck className="h-3.5 w-3.5 mr-1" /> Mark Negotiated
                </Button>
              )}
              {canConvertToContract && (
                <Button size="sm" className="shrink-0 bg-emerald-600 hover:bg-emerald-700 text-white" onClick={() => setConvertToContractOpen(true)} data-testid="btn-convert-to-contract">
                  <FileSignature className="h-3.5 w-3.5 mr-1" /> Convert to Contract
                </Button>
              )}
              {canRepairMissingContract && (
                <Button size="sm" className="shrink-0 bg-amber-600 hover:bg-amber-700 text-white" onClick={() => repairContractMutation.mutate()} disabled={repairContractMutation.isPending} data-testid="btn-create-missing-contract">
                  {repairContractMutation.isPending ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : <FileSignature className="h-3.5 w-3.5 mr-1" />} Create Missing Contract
                </Button>
              )}
              {proposal.status === "approved" && isAdmin && (
                <Button size="sm" variant="outline" className="shrink-0 border-violet-300 text-violet-700" onClick={() => actionMutation.mutate({ action: "request-signature" })} disabled={actionMutation.isPending} data-testid="btn-request-signature">
                  <FileSignature className="h-3.5 w-3.5 mr-1" /> Request Signature
                </Button>
              )}
              {isFinalizedProposal && isAdmin && !proposal.convertedToInvoiceId && (
                <Button size="sm" variant="outline" className="shrink-0" onClick={() => actionMutation.mutate({ action: "convert-to-invoice" })} disabled={actionMutation.isPending || !proposalContractId} data-testid="btn-convert-invoice" title={proposalContractId ? "Create invoice from this proposal" : "Create a contract before invoicing this finalized proposal"}>
                  <FilePlus className="h-3.5 w-3.5 mr-1" /> Create Invoice
                </Button>
              )}
              {canCreateRevision && (
                <Button size="sm" variant="outline" className="shrink-0" onClick={() => revisionMutation.mutate()} disabled={revisionMutation.isPending} data-testid="btn-create-revision-from-detail">
                  <RotateCcw className="h-3.5 w-3.5 mr-1" /> New Revision
                </Button>
              )}
              {canAcceptCounteroffer && (
                <Button size="sm" className="shrink-0 bg-green-600 hover:bg-green-700 text-white" onClick={() => actionMutation.mutate({ action: "accept-counteroffer" })} disabled={actionMutation.isPending} data-testid="btn-accept-counteroffer">
                  <HandshakeIcon className="h-3.5 w-3.5 mr-1" /> Accept Counter
                </Button>
              )}
              {canRejectCounteroffer && (
                <Button size="sm" variant="outline" className="shrink-0 border-red-300 text-red-700" onClick={() => actionMutation.mutate({ action: "reject-counteroffer" })} disabled={actionMutation.isPending} data-testid="btn-reject-counteroffer">
                  <XCircle className="h-3.5 w-3.5 mr-1" /> Reject Counter
                </Button>
              )}
              {canRejectCounteroffer && (
                <Button size="sm" variant="outline" className="shrink-0 border-amber-300 text-amber-700" onClick={() => revisionMutation.mutate()} disabled={revisionMutation.isPending} data-testid="btn-counter-back">
                  <ArrowLeftRight className="h-3.5 w-3.5 mr-1" /> Counter Back
                </Button>
              )}
              {["sent", "viewed", "approved", "signed", "negotiated", "countered"].includes(proposal.status) && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="shrink-0 text-muted-foreground"
                  data-testid="btn-copy-client-link"
                  onClick={async () => {
                    try {
                      // Use existing share_token or generate one via the admin endpoint
                      let shareToken: string = proposal.shareToken || "";
                      if (!shareToken) {
                        const r = await fetch(`/api/contractor-proposals/${proposal.id}/share-token`, {
                          method: "POST",
                          credentials: "include",
                        });
                        if (!r.ok) throw new Error("Could not generate share link");
                        const d = await r.json();
                        shareToken = d.shareToken;
                      }
                      const url = `${window.location.origin}/proposal/${proposal.id}?token=${shareToken}`;
                      await navigator.clipboard.writeText(url);
                      toast({ title: "Client link copied", description: "Share this link with your client." });
                    } catch {
                      toast({ title: "Could not copy link", variant: "destructive" });
                    }
                  }}
                >
                  <Link2 className="h-3.5 w-3.5 mr-1" /> Copy Client Link
                </Button>
              )}
            </div>
          )}
        </SheetHeader>

        {isFinalizedProposal && (
          <div className="shrink-0 border-b bg-muted/20 px-6 py-3" data-testid="panel-proposal-workflow-diagnostics">
            <div className="mb-2"><WorkflowNote workflow={proposal.workflow} viewer={isAdmin ? "administrator" : "contractor"} /></div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
              <div><span className="text-muted-foreground">Proposal ID</span><div className="font-mono truncate">{proposal.id}</div></div>
              <div><span className="text-muted-foreground">Contract ID</span><div className="font-mono truncate">{proposalContractId || "Missing"}</div></div>
              <div><span className="text-muted-foreground">Workflow Stage</span><div>{proposal.workflowStage || (proposalContractId ? "Contract Created" : "Final")}</div></div>
              <div><span className="text-muted-foreground">Contract Created</span><div>{proposal.workflowContractCreatedAt ? fmtDate(proposal.workflowContractCreatedAt) : "—"}</div></div>
              <div><span className="text-muted-foreground">Invoice Count</span><div>{proposal.workflowInvoiceCount ?? (proposal.convertedToInvoiceId ? 1 : 0)}</div></div>
              <div><span className="text-muted-foreground">Last Event</span><div>{proposal.workflowLastEvent || "—"}</div></div>
              <div className="md:col-span-2"><span className="text-muted-foreground">Workflow Error</span><div className={proposal.workflowError ? "text-red-600" : ""}>{proposal.workflowError || "None"}</div></div>
            </div>
          </div>
        )}

        <Tabs value={tab} onValueChange={handleTabChange} className="flex flex-col flex-1 min-h-0">
          <TabsList className="shrink-0 w-full rounded-none border-b bg-transparent h-auto p-0 justify-start gap-0 overflow-x-auto">
            {[
              { value: "overview", label: "Overview" },
              { value: "scope", label: "Scope & Pricing" },
              { value: "terms", label: "Terms" },
              { value: "attachments", label: `Attachments${attachments.length > 0 ? ` (${attachments.length})` : ""}` },
              { value: "history", label: `History${events.length > 0 ? ` (${events.length})` : ""}` },
              { value: "thread", label: "Thread" },
            ].map(t => (
              <TabsTrigger key={t.value} value={t.value}
                className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent px-4 py-2.5 text-sm whitespace-nowrap"
                data-testid={`tab-detail-${t.value}`}>
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>

          <ScrollArea className="flex-1">
            {/* Overview */}
            <TabsContent value="overview" className="m-0 p-6 space-y-4">
              {/* Superseded banner — shown when this version has been replaced */}
              {proposal.status === "superseded" && (
                <div className="flex gap-3 rounded-lg border border-slate-300 bg-slate-50 dark:bg-slate-900/40 p-4" data-testid="banner-superseded">
                  <GitBranch className="h-5 w-5 text-slate-500 shrink-0 mt-0.5" />
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold text-slate-700 dark:text-slate-300 text-sm">Superseded Version</p>
                    <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
                      This version has been replaced by a newer revision. It is read-only and cannot be edited.
                      {(proposal as any).supersededById && " A newer version exists in the proposals list."}
                    </p>
                  </div>
                </div>
              )}
              {/* Counteroffer banner — shown to contractor when admin has countered */}
              {!isAdmin && proposal.status === "countered" && (
                <div className="flex gap-3 rounded-lg border border-violet-300 bg-violet-50 dark:bg-violet-950/30 p-4" data-testid="banner-countered">
                  <HandshakeIcon className="h-5 w-5 text-violet-600 shrink-0 mt-0.5" />
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold text-violet-800 dark:text-violet-300 text-sm">Counteroffer Received</p>
                    {(proposal as any).counterofferNotes || (proposal as any).counteroffer_notes ? (
                      <p className="text-sm text-violet-700 dark:text-violet-400 mt-1 whitespace-pre-wrap">
                        {(proposal as any).counterofferNotes || (proposal as any).counteroffer_notes}
                      </p>
                    ) : (
                      <p className="text-sm text-violet-700 dark:text-violet-400 mt-1">The company has sent a counteroffer. Please review and respond below.</p>
                    )}
                    <div className="flex flex-wrap gap-2 mt-3">
                      <Button size="sm" className="bg-violet-600 hover:bg-violet-700 text-white" onClick={() => actionMutation.mutate({ action: "submit" })} disabled={actionMutation.isPending} data-testid="btn-resubmit-countered">
                        <Send className="h-3.5 w-3.5 mr-1" /> Resubmit Revised Proposal
                      </Button>
                    </div>
                  </div>
                </div>
              )}
              {/* Revision request banner — shown to contractor when revision is requested */}
              {!isAdmin && proposal.status === "revision_requested" && (
                <div className="flex gap-3 rounded-lg border border-orange-300 bg-orange-50 dark:bg-orange-950/30 p-4" data-testid="banner-revision-requested">
                  <RotateCcw className="h-5 w-5 text-orange-600 shrink-0 mt-0.5" />
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold text-orange-800 dark:text-orange-300 text-sm">Revision Requested</p>
                    {proposal.rejectionReason ? (
                      <p className="text-sm text-orange-700 dark:text-orange-400 mt-1 whitespace-pre-wrap">{proposal.rejectionReason}</p>
                    ) : (
                      <p className="text-sm text-orange-700 dark:text-orange-400 mt-1">Please review and resubmit your proposal.</p>
                    )}
                    {canSubmit && (
                      <Button size="sm" className="mt-3 bg-orange-600 hover:bg-orange-700 text-white" onClick={() => actionMutation.mutate({ action: "submit" })} disabled={actionMutation.isPending} data-testid="btn-resubmit-from-banner">
                        <Send className="h-3.5 w-3.5 mr-1" /> Resubmit for Review
                      </Button>
                    )}
                  </div>
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-sm">
                <div>
                  <p className="text-muted-foreground text-xs">Issue Date</p>
                  <p className="font-medium">{fmtDate(proposal.issueDate)}</p>
                </div>
                {proposal.expirationDate && (
                  <div>
                    <p className="text-muted-foreground text-xs">Expires</p>
                    <p className="font-medium">{fmtDate(proposal.expirationDate)}</p>
                  </div>
                )}
                {proposal.estimatorName && (
                  <div>
                    <p className="text-muted-foreground text-xs">Prepared By</p>
                    <p className="font-medium">{proposal.estimatorName}</p>
                  </div>
                )}
                <div>
                  <p className="text-muted-foreground text-xs">Total Value</p>
                  <p className="font-bold text-primary text-lg">{fmt(proposal.amount)}</p>
                </div>
              </div>

              {/* Traceability chain */}
              {(proposal.convertedToContractId || (proposal as any).archivedDocumentId || (proposal as any).archivedToDocumentsAt) && (
                <div className="flex flex-wrap gap-2">
                  {proposal.convertedToContractId && (
                    <span className="inline-flex items-center gap-1.5 text-xs bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 rounded-full px-3 py-1" data-testid="chip-proposal-related-contract">
                      <FileText className="h-3 w-3" /> Converted to Contract
                    </span>
                  )}
                  {(proposal as any).archivedToDocumentsAt && (
                    <span className="inline-flex items-center gap-1.5 text-xs bg-green-50 dark:bg-green-950/30 border border-green-200 dark:border-green-800 text-green-700 dark:text-green-300 rounded-full px-3 py-1" data-testid="chip-proposal-archived">
                      <Archive className="h-3 w-3" /> Archived to Documents
                    </span>
                  )}
                  {(proposal as any).archivedDocumentId && (
                    <a href={`/api/contractor-proposals/${proposal.id}/pdf`} target="_blank" rel="noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs bg-slate-50 dark:bg-slate-900/30 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 rounded-full px-3 py-1 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors" data-testid="link-view-pdf-proposal">
                      <Download className="h-3 w-3" /> View Archived PDF
                    </a>
                  )}
                </div>
              )}

              {proposal.clientMessage && (
                <div className="bg-muted/40 rounded-lg p-4 italic text-sm text-muted-foreground border-l-2 border-primary/30">
                  "{proposal.clientMessage}"
                </div>
              )}

              {proposal.description && (
                <div>
                  <p className="text-xs text-muted-foreground mb-1">Project Description</p>
                  <p className="text-sm">{proposal.description}</p>
                </div>
              )}

              {proposal.status === "approved" && proposal.approvalName && (
                <div className="border-2 border-green-500 rounded-lg p-4 bg-green-50 dark:bg-green-950/20">
                  <div className="flex items-center gap-2 mb-1">
                    <CheckCircle className="h-5 w-5 text-green-600" />
                    <p className="font-semibold text-green-700">Approved</p>
                  </div>
                  <p className="text-sm text-green-700">By <strong>{proposal.approvalName}</strong> ({proposal.approvalEmail})</p>
                  <p className="text-xs text-green-600 mt-1">{fmtDate(proposal.approvalAt)}</p>
                </div>
              )}

              {latestCounter && (
                <div className="border-2 border-blue-400 rounded-lg p-4 bg-blue-50 dark:bg-blue-950/20">
                  <div className="flex items-center gap-2 mb-3">
                    <ArrowUpDown className="h-5 w-5 text-blue-600" />
                    <p className="font-semibold text-blue-700">Counter Offer Received</p>
                    <span className="text-xs text-blue-500 ml-auto">{fmtDate(latestCounter.createdAt)}</span>
                  </div>
                  {/* Field-by-field comparison table */}
                  <div className="space-y-2 mb-3">
                    {(proposal.amount || latestCounter.proposedAmount) && (
                      <div className="grid grid-cols-3 gap-2 text-xs items-center border-b border-blue-200 pb-1">
                        <span className="text-muted-foreground font-medium">Budget</span>
                        <span className="text-foreground">{proposal.amount ? fmt(proposal.amount) : "—"}</span>
                        <span className={`font-bold ${latestCounter.proposedAmount && proposal.amount && parseFloat(latestCounter.proposedAmount) < parseFloat(proposal.amount) ? "text-red-600" : "text-blue-700"}`}>
                          {latestCounter.proposedAmount ? fmt(latestCounter.proposedAmount) : "unchanged"}
                          {latestCounter.proposedAmount && proposal.amount && (
                            <span className="ml-1 font-normal opacity-70">
                              ({parseFloat(latestCounter.proposedAmount) < parseFloat(proposal.amount) ? "▼" : "▲"} {fmt(Math.abs(parseFloat(latestCounter.proposedAmount) - parseFloat(proposal.amount)))})
                            </span>
                          )}
                        </span>
                      </div>
                    )}
                    {(proposal.estimatedHours || latestCounter.proposedHours) && (
                      <div className="grid grid-cols-3 gap-2 text-xs items-center border-b border-blue-200 pb-1">
                        <span className="text-muted-foreground font-medium">Hours</span>
                        <span className="text-foreground">{proposal.estimatedHours ? `${proposal.estimatedHours}h` : "—"}</span>
                        <span className="font-bold text-blue-700">{latestCounter.proposedHours ? `${latestCounter.proposedHours}h` : "unchanged"}</span>
                      </div>
                    )}
                    {(proposal.paymentTerms || latestCounter.proposedTerms) && (
                      <div className="grid grid-cols-3 gap-2 text-xs items-center border-b border-blue-200 pb-1">
                        <span className="text-muted-foreground font-medium">Payment Terms</span>
                        <span className="text-foreground truncate">{proposal.paymentTerms || "—"}</span>
                        <span className="font-bold text-blue-700 truncate">{latestCounter.proposedTerms || "unchanged"}</span>
                      </div>
                    )}
                    {(proposal.tradeTerms || latestCounter.proposedTradeTerms) && (
                      <div className="grid grid-cols-3 gap-2 text-xs items-center">
                        <span className="text-muted-foreground font-medium">Trade Terms</span>
                        <span className="text-foreground truncate">{proposal.tradeTerms || "—"}</span>
                        <span className="font-bold text-blue-700 truncate">{latestCounter.proposedTradeTerms || "unchanged"}</span>
                      </div>
                    )}
                    <div className="grid grid-cols-3 text-xs text-muted-foreground pt-1">
                      <span />
                      <span className="italic">Original</span>
                      <span className="italic font-medium text-blue-600">Counter</span>
                    </div>
                  </div>
                  {latestCounter.counterNotes && (
                    <p className="text-sm text-blue-700 italic mb-3 border-t border-blue-200 pt-2">"{latestCounter.counterNotes}"</p>
                  )}
                  {!isAdmin && (
                    <div className="flex gap-2">
                      <Button size="sm" className="bg-blue-600 hover:bg-blue-700 text-white"
                        onClick={async () => {
                          await apiRequest("PATCH", `/api/contractor-proposals/${proposal.id}/negotiations/${latestCounter.id}`, { status: "accepted" });
                          queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals", proposal.id, "negotiations"] });
                          queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals"] });
                          toast({ title: "Counter offer accepted" });
                          onRefresh();
                        }}
                        disabled={actionMutation.isPending}
                        data-testid="btn-accept-counter">
                        <CheckCircle className="h-3.5 w-3.5 mr-1" /> Accept Counter
                      </Button>
                      <Button size="sm" variant="outline" onClick={onEdit}
                        data-testid="btn-resubmit-revised">
                        <Edit className="h-3.5 w-3.5 mr-1" /> Submit Revised Proposal
                      </Button>
                    </div>
                  )}
                </div>
              )}

              {proposal.internalNotes && (
                <div className="bg-yellow-50 dark:bg-yellow-950/20 rounded-lg p-3 border border-yellow-200">
                  <p className="text-xs font-medium text-yellow-700 mb-1">Internal Notes</p>
                  <p className="text-sm text-yellow-800 dark:text-yellow-200">{proposal.internalNotes}</p>
                </div>
              )}

              {(proposal.workType || proposal.paymentType || proposal.estimatedHours) && (
                <div className="rounded-lg border p-3 space-y-2">
                  <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Work Details</p>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
                    {proposal.workType && (
                      <div>
                        <p className="text-xs text-muted-foreground">Type</p>
                        <p className="font-medium capitalize">{proposal.workType.replace(/_/g, " ")}</p>
                      </div>
                    )}
                    {proposal.paymentType && (
                      <div>
                        <p className="text-xs text-muted-foreground">Structure</p>
                        <p className="font-medium capitalize">{proposal.paymentType.replace(/_/g, " ")}</p>
                      </div>
                    )}
                    {proposal.estimatedHours && (
                      <div>
                        <p className="text-xs text-muted-foreground">Est. Hours</p>
                        <p className="font-medium">{proposal.estimatedHours}h</p>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {(proposal.projectClass || proposal.costCenter || proposal.urgency || proposal.laborMaterialsSplit) && (
                <div className="rounded-lg border p-3 space-y-2">
                  <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Project Intake</p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-sm">
                    {proposal.costCenter && (
                      <div>
                        <p className="text-xs text-muted-foreground">Cost Center</p>
                        <p className="font-medium">{proposal.costCenter}</p>
                      </div>
                    )}
                    {proposal.projectClass && (
                      <div>
                        <p className="text-xs text-muted-foreground">Project Type</p>
                        <p className="font-medium capitalize">{String(proposal.projectClass).replace(/_/g, " ")}</p>
                      </div>
                    )}
                    {proposal.urgency && (
                      <div>
                        <p className="text-xs text-muted-foreground">Urgency</p>
                        <p className="font-medium capitalize">{proposal.urgency}</p>
                      </div>
                    )}
                    {proposal.laborMaterialsSplit && (
                      <div>
                        <p className="text-xs text-muted-foreground">Labor/Materials</p>
                        <p className="font-medium capitalize">{String(proposal.laborMaterialsSplit).replace(/_/g, " ")}</p>
                      </div>
                    )}
                  </div>
                  {proposal.siteNotes && (
                    <div>
                      <p className="text-xs text-muted-foreground">Site Notes</p>
                      <p className="text-sm">{proposal.siteNotes}</p>
                    </div>
                  )}
                </div>
              )}
            </TabsContent>

            {/* Scope & Pricing */}
            <TabsContent value="scope" className="m-0 p-6 space-y-5">
              {proposal.scopeOfWork && (
                <div>
                  <h3 className="text-sm font-semibold mb-2 pb-1 border-b">Scope of Work</h3>
                  <p className="text-sm whitespace-pre-wrap text-foreground/80">{proposal.scopeOfWork}</p>
                </div>
              )}
              {proposal.assumptions && (
                <div>
                  <h3 className="text-sm font-semibold mb-2 pb-1 border-b">Assumptions</h3>
                  <p className="text-sm whitespace-pre-wrap text-foreground/80">{proposal.assumptions}</p>
                </div>
              )}
              {proposal.exclusions && (
                <div>
                  <h3 className="text-sm font-semibold mb-2 pb-1 border-b">Exclusions</h3>
                  <p className="text-sm whitespace-pre-wrap text-foreground/80">{proposal.exclusions}</p>
                </div>
              )}
              {proposal.scheduleNotes && (
                <div>
                  <h3 className="text-sm font-semibold mb-2 pb-1 border-b">Schedule</h3>
                  <p className="text-sm whitespace-pre-wrap text-foreground/80">{proposal.scheduleNotes}</p>
                </div>
              )}

              {lineItems.length > 0 && (
                <div>
                  <h3 className="text-sm font-semibold mb-2 pb-1 border-b">Pricing</h3>
                  <table className="w-full text-sm">
                    <thead><tr className="text-muted-foreground border-b">
                      <th className="text-left py-1 font-medium">Item</th>
                      <th className="text-right py-1 font-medium">Qty</th>
                      <th className="text-right py-1 font-medium">Unit $</th>
                      <th className="text-right py-1 font-medium">Total</th>
                    </tr></thead>
                    <tbody className="divide-y divide-border">
                      {lineItems.filter(i => i.selected).map(item => (
                        <tr key={item.id}>
                          <td className="py-1.5">
                            <p>{item.name}{item.optional ? " (Optional)" : ""}</p>
                            {item.description && <p className="text-xs text-muted-foreground">{item.description}</p>}
                          </td>
                          <td className="text-right py-1.5">{item.quantity}</td>
                          <td className="text-right py-1.5">{fmt(item.unitPrice)}</td>
                          <td className="text-right py-1.5 font-medium">{fmt(item.lineTotal)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="mt-3 border-t pt-3 space-y-1 text-sm max-w-xs ml-auto">
                    <div className="flex justify-between"><span className="text-muted-foreground">Subtotal</span><span>{fmt(subtotal)}</span></div>
                    {tax > 0 && <div className="flex justify-between"><span className="text-muted-foreground">Tax</span><span>{fmt(tax)}</span></div>}
                    {discount > 0 && <div className="flex justify-between"><span className="text-muted-foreground">Discount</span><span>-{fmt(discount)}</span></div>}
                    <div className="flex justify-between font-semibold border-t pt-1"><span>Total</span><span className="text-primary">{fmt(total || parseFloat(proposal.amount ?? "0"))}</span></div>
                  </div>
                </div>
              )}
            </TabsContent>

            {/* Terms */}
            <TabsContent value="terms" className="m-0 p-6 space-y-4">
              {[
                { label: "Payment Terms", value: proposal.paymentTerms },
                { label: "Warranty / Guarantee", value: proposal.warrantyNotes },
                { label: "Materials", value: proposal.materials },
                { label: "Change Order Terms", value: proposal.changeOrderTerms },
                { label: "Additional Notes", value: proposal.notes },
              ].map(({ label, value }) => value ? (
                <div key={label}>
                  <h3 className="text-sm font-semibold mb-1 text-muted-foreground">{label}</h3>
                  <p className="text-sm whitespace-pre-wrap">{value}</p>
                </div>
              ) : null)}
              {!proposal.paymentTerms && !proposal.warrantyNotes && !proposal.notes && (
                <p className="text-center text-muted-foreground text-sm py-8">No terms specified</p>
              )}
            </TabsContent>

            {/* Attachments */}
            <TabsContent value="attachments" className="m-0 p-6">
              {attachments.length === 0 ? (
                <p className="text-center text-muted-foreground text-sm py-8">No attachments</p>
              ) : (
                <div className="space-y-2">
                  {attachments.map((att: any) => (
                    <div key={att.id} className="flex items-center justify-between p-3 border rounded-lg">
                      <div className="flex items-center gap-3">
                        <Paperclip className="h-4 w-4 text-muted-foreground" />
                        <div>
                          <p className="text-sm font-medium">{att.file_name}</p>
                          <p className="text-xs text-muted-foreground capitalize">{att.attachment_type?.replace(/_/g, " ")}</p>
                        </div>
                      </div>
                      <Button size="sm" variant="ghost" asChild>
                        <a href={att.file_path?.startsWith("/") ? att.file_path : `/${att.file_path}`} target="_blank" rel="noreferrer" data-testid={`btn-download-att-${att.id}`}>
                          <Download className="h-4 w-4" />
                        </a>
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </TabsContent>

            {/* History / Version History */}
            <TabsContent value="history" className="m-0 p-6 space-y-6">
              {versions.length > 0 && (
                <div>
                  <h3 className="text-sm font-semibold mb-2 flex items-center gap-1.5">
                    <Layers className="h-4 w-4 text-primary" /> Version Snapshots
                  </h3>
                  <div className="space-y-2">
                    {versions.map((v) => (
                      <div key={v.id} className="flex items-center gap-3 rounded-lg border px-3 py-2">
                        <div className="h-7 w-7 rounded-full bg-primary/10 flex items-center justify-center text-xs font-bold text-primary shrink-0">
                          V{v.version}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium">V{v.version}</p>
                          <p className="text-xs text-muted-foreground">{fmtDate(v.createdAt)}</p>
                          {v.changeNotes && <p className="text-xs text-muted-foreground italic truncate">"{v.changeNotes}"</p>}
                        </div>
                        <Button size="sm" variant="outline" onClick={() => setSelectedVersion(v)} data-testid={`btn-view-version-${v.version}`}>
                          <Eye className="h-3.5 w-3.5 mr-1" /> View
                        </Button>
                      </div>
                    ))}
                  </div>
                  <Separator className="mt-4" />
                </div>
              )}
              <div>
                {versions.length > 0 && <h3 className="text-sm font-semibold mb-2 flex items-center gap-1.5"><History className="h-4 w-4 text-primary" /> Activity Log</h3>}
                {events.length === 0 ? (
                  <p className="text-center text-muted-foreground text-sm py-8">No history yet.</p>
                ) : (
                  <div className="space-y-3">
                    {events.map((ev, i) => (
                      <div key={ev.id} className="flex gap-3">
                        <div className="flex flex-col items-center">
                          <div className={cn(
                            "h-7 w-7 rounded-full flex items-center justify-center shrink-0",
                            ev.eventType === "approved" ? "bg-green-100" :
                            ev.eventType === "rejected" ? "bg-red-100" :
                            ev.eventType === "submitted" ? "bg-blue-100" :
                            ev.eventType === "client_message" ? "bg-violet-100" :
                            "bg-primary/10"
                          )}>
                            {ev.eventType === "approved" ? <CheckCircle className="h-3.5 w-3.5 text-green-600" /> :
                             ev.eventType === "rejected" ? <XCircle className="h-3.5 w-3.5 text-red-600" /> :
                             ev.eventType === "submitted" ? <Send className="h-3.5 w-3.5 text-blue-600" /> :
                             ev.eventType === "client_message" ? <MessageSquare className="h-3.5 w-3.5 text-violet-600" /> :
                             <History className="h-3.5 w-3.5 text-primary" />}
                          </div>
                          {i < events.length - 1 && <div className="w-0.5 flex-1 bg-border mt-1" />}
                        </div>
                        <div className="pb-4 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-sm font-medium capitalize">{normalizeEventType(ev.eventType)}</p>
                            {ev.eventType === "admin_reply" && (
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-6 text-xs px-2 text-emerald-700 hover:text-emerald-800 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/30"
                                onClick={() => handleTabChange("thread")}
                                data-testid={`btn-view-thread-${ev.id}`}
                              >
                                View in Thread →
                              </Button>
                            )}
                          </div>
                          <p className="text-xs text-muted-foreground">{fmtDate(ev.createdAt)} — {ev.actorName || "System"}{ev.actorEmail ? ` (${ev.actorEmail})` : ""}</p>
                          {ev.notes && ev.eventType === "client_message" && (
                            <p className="text-xs mt-1 px-2 py-1.5 rounded bg-violet-50 dark:bg-violet-950/30 border border-violet-200 dark:border-violet-800 text-violet-800 dark:text-violet-200 whitespace-pre-wrap">{ev.notes}</p>
                          )}
                          {ev.notes && ev.eventType === "admin_reply" && (
                            <p className="text-xs mt-1 px-2 py-1.5 rounded bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 whitespace-pre-wrap">{ev.notes}</p>
                          )}
                          {ev.notes && ev.eventType !== "client_message" && ev.eventType !== "admin_reply" && <p className="text-xs text-muted-foreground mt-0.5 italic">"{ev.notes}"</p>}
                          {ev.oldStatus && ev.newStatus && (
                            <p className="text-xs text-muted-foreground mt-0.5">
                              <span className="capitalize">{ev.oldStatus.replace(/_/g, " ")}</span>
                              <ChevronRight className="h-3 w-3 inline mx-0.5" />
                              <span className="capitalize">{ev.newStatus.replace(/_/g, " ")}</span>
                            </p>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </TabsContent>

            {/* Negotiation Thread */}
            <TabsContent value="thread" className="m-0 p-6 space-y-4">
              <div className="space-y-3" data-testid="thread-messages-container">
                {(() => {
                  type ThreadItem = { id: string; ts: string; kind: "event" | "negotiation"; data: ProposalEvent | Negotiation };
                  const clientViewedEvents = events.filter(e => e.eventType === "client_viewed");
                  const items: ThreadItem[] = [
                    ...events.filter(e => e.notes).map(e => ({ id: `evt-${e.id}`, ts: e.createdAt, kind: "event" as const, data: e })),
                    ...negotiations.map(n => ({ id: `neg-${n.id}`, ts: n.createdAt, kind: "negotiation" as const, data: n })),
                  ].sort((a, b) => {
                    const diff = new Date(a.ts).getTime() - new Date(b.ts).getTime();
                    if (diff !== 0) return diff;
                    if (a.kind !== b.kind) return a.kind === "event" ? -1 : 1;
                    return a.id.localeCompare(b.id);
                  });

                  if (items.length === 0) return (
                    <div className="text-center py-6 text-muted-foreground">
                      <MessageCircle className="h-8 w-8 mx-auto mb-2 opacity-30" />
                      <p className="text-sm">No messages yet</p>
                      <p className="text-xs">Notes from actions and counter-offers will appear here</p>
                    </div>
                  );

                  return items.map(item => {
                    if (item.kind === "event") {
                      const ev = item.data as ProposalEvent;

                      // ── Chat bubbles for client/admin messages ─────────────
                      if (ev.eventType === "client_message" || ev.eventType === "admin_reply") {
                        const isAdminMsg = ev.eventType === "admin_reply";
                        const seenAt = isAdminMsg
                          ? clientViewedEvents.find(v => new Date(v.createdAt).getTime() > new Date(ev.createdAt).getTime())
                          : undefined;
                        return (
                          <div key={item.id} className={`flex flex-col ${isAdminMsg ? "items-end" : "items-start"}`} data-testid={`thread-bubble-${ev.id}`}>
                            <div className={cn(
                              "max-w-[80%] rounded-lg px-3 py-2.5 text-sm shadow-sm",
                              isAdminMsg
                                ? "rounded-br-sm bg-emerald-600 text-white"
                                : "bg-violet-50 border border-violet-200 rounded-bl-sm text-violet-900 dark:bg-violet-950/30 dark:border-violet-800 dark:text-violet-100"
                            )}>
                              <div className={cn("text-xs font-semibold mb-1", isAdminMsg ? "text-emerald-100" : "text-violet-600 dark:text-violet-300")}>
                                {isAdminMsg ? (ev.actorName || "Admin") : (ev.actorName || "Client")}
                              </div>
                              <p className="whitespace-pre-wrap leading-relaxed">{ev.notes || ""}</p>
                              <div className={cn("text-xs mt-1.5", isAdminMsg ? "text-emerald-200" : "text-muted-foreground/70")}>
                                {fmtDate(ev.createdAt)}
                              </div>
                            </div>
                            {isAdminMsg && seenAt && (
                              <div className="flex items-center gap-1 mt-0.5 text-xs text-muted-foreground" data-testid={`seen-indicator-${ev.id}`}>
                                <Eye className="h-3 w-3 text-emerald-500" />
                                <span className="text-emerald-600 dark:text-emerald-400">Seen · {fmtDate(seenAt.createdAt)}</span>
                              </div>
                            )}
                          </div>
                        );
                      }

                      // ── Generic event card ─────────────────────────────────
                      return (
                        <div key={item.id} className={cn(
                          "rounded-lg p-3 text-sm border",
                          ev.eventType === "approved" ? "bg-green-50 border-green-200 dark:bg-green-950/20" :
                          ev.eventType === "rejected" ? "bg-red-50 border-red-200 dark:bg-red-950/20" :
                          ev.eventType === "revision_requested" ? "bg-orange-50 border-orange-200 dark:bg-orange-950/20" :
                          ev.eventType === "counter" ? "bg-blue-50 border-blue-200 dark:bg-blue-950/20" :
                          "bg-muted/40"
                        )}>
                          <div className="flex items-center justify-between mb-1">
                            <span className="text-xs font-semibold capitalize text-muted-foreground">{(ev.eventType ?? "event").replace(/_/g, " ")}</span>
                            <span className="text-xs text-muted-foreground">{fmtDate(ev.createdAt)} · {ev.actorName || "System"}</span>
                          </div>
                          <p className="italic">"{ev.notes}"</p>
                        </div>
                      );
                    } else {
                      const neg = item.data as Negotiation;
                      const fromLabel = neg.direction === "company_to_contractor" ? "Company → Contractor" : "Contractor → Company";
                      const statusColor = neg.status === "accepted" ? "bg-green-50 border-green-200 dark:bg-green-950/20" : neg.status === "rejected" ? "bg-red-50 border-red-200 dark:bg-red-950/20" : "bg-blue-50 border-blue-200 dark:bg-blue-950/20";
                      return (
                        <div key={item.id} className={cn("rounded-lg p-3 text-sm border", statusColor)}>
                          <div className="flex items-center justify-between mb-2">
                            <span className="text-xs font-semibold text-blue-700 dark:text-blue-300">Counter Offer · {fromLabel}</span>
                            <span className="text-xs text-muted-foreground">{fmtDate(neg.createdAt)} · {neg.status}</span>
                          </div>
                          <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs mb-2">
                            {neg.proposedAmount && <><span className="text-muted-foreground">Budget:</span><span className="font-medium">{fmt(neg.proposedAmount)}</span></>}
                            {neg.proposedHours && <><span className="text-muted-foreground">Hours:</span><span className="font-medium">{neg.proposedHours} hrs</span></>}
                            {neg.proposedTerms && <><span className="text-muted-foreground">Terms:</span><span className="font-medium">{neg.proposedTerms}</span></>}
                            {neg.proposedTradeTerms && <><span className="text-muted-foreground">Trade:</span><span className="font-medium">{neg.proposedTradeTerms}</span></>}
                          </div>
                          {neg.counterNotes && <p className="italic text-muted-foreground">"{neg.counterNotes}"</p>}
                          {neg.responseNotes && (
                            <div className="mt-2 pt-2 border-t border-current/10">
                              <span className="text-xs text-muted-foreground">Response: </span>
                              <span className="text-xs italic">"{neg.responseNotes}"</span>
                              {neg.respondedAt && <span className="text-xs text-muted-foreground ml-2">· {fmtDate(neg.respondedAt)}</span>}
                            </div>
                          )}
                        </div>
                      );
                    }
                  });
                })()}
              </div>
              <div ref={threadBottomRef} />

              {canAdminAction && (
                <div className="border-t pt-4 space-y-2">
                  <Label className="text-xs text-muted-foreground">Add a note (visible to contractor)</Label>
                  <Textarea
                    value={commentText}
                    onChange={e => setCommentText(e.target.value)}
                    placeholder="Type a message or feedback..."
                    rows={3}
                    data-testid="textarea-thread-comment"
                  />
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" onClick={() => actionMutation.mutate({ action: "request-revision", body: { revisionNotes: commentText } })} disabled={actionMutation.isPending || !commentText} data-testid="btn-thread-request-revision">
                      <RotateCcw className="h-3.5 w-3.5 mr-1" /> Request Revision
                    </Button>
                    <Button size="sm" className="bg-green-600 hover:bg-green-700 text-white" onClick={() => actionMutation.mutate({ action: "accept", body: { notes: commentText } })} disabled={actionMutation.isPending} data-testid="btn-thread-approve">
                      <CheckCircle className="h-3.5 w-3.5 mr-1" /> Approve
                    </Button>
                  </div>
                </div>
              )}

              {/* Reply to Client — visible to admins on any proposal status */}
              {isAdmin && (
                <div className="border-t pt-4 space-y-2" data-testid="thread-reply-form">
                  <Label className="text-xs font-semibold flex items-center gap-1.5">
                    <Reply className="h-3.5 w-3.5 text-emerald-600" />
                    Reply to Client
                  </Label>
                  <Textarea
                    value={threadReplyText}
                    onChange={e => setThreadReplyText(e.target.value)}
                    placeholder="Write a reply visible to the client in their proposal portal…"
                    rows={3}
                    data-testid="textarea-thread-reply"
                  />
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    {proposal.clientEmail ? (
                      <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={threadReplyNotifyClient}
                          onChange={e => setThreadReplyNotifyClient(e.target.checked)}
                          className="rounded"
                          data-testid="checkbox-notify-client"
                        />
                        Notify client by email ({proposal.clientEmail})
                      </label>
                    ) : (
                      <span className="text-xs text-muted-foreground">No client email on file — reply logged only</span>
                    )}
                    <Button
                      size="sm"
                      className="bg-emerald-600 hover:bg-emerald-700 text-white shrink-0"
                      onClick={() => threadReplyMutation.mutate()}
                      disabled={threadReplyMutation.isPending || !threadReplyText.trim()}
                      data-testid="btn-send-thread-reply"
                    >
                      {threadReplyMutation.isPending
                        ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />
                        : <Reply className="h-3.5 w-3.5 mr-1" />}
                      Send Reply
                    </Button>
                  </div>
                </div>
              )}
            </TabsContent>
          </ScrollArea>
        </Tabs>
      </SheetContent>

      {/* Reject Dialog */}
      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Reject Proposal</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">Please provide a reason for rejecting this proposal. The contractor will be notified.</p>
            <Textarea value={rejectReason} onChange={e => setRejectReason(e.target.value)} placeholder="Reason for rejection..." rows={4} data-testid="textarea-reject-reason" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejectOpen(false)}>Cancel</Button>
            <Button variant="destructive" onClick={() => actionMutation.mutate({ action: "reject", body: { rejectionReason: rejectReason } })} disabled={actionMutation.isPending} data-testid="btn-confirm-reject">
              {actionMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
              Reject Proposal
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Revision Dialog */}
      <Dialog open={revisionOpen} onOpenChange={setRevisionOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Request Revision</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">Describe what changes are needed. The contractor will revise and resubmit.</p>
            <Textarea value={revisionNotes} onChange={e => setRevisionNotes(e.target.value)} placeholder="What needs to be changed..." rows={4} data-testid="textarea-revision-notes" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRevisionOpen(false)}>Cancel</Button>
            <Button variant="outline" className="border-orange-300 text-orange-700" onClick={() => actionMutation.mutate({ action: "request-revision", body: { revisionNotes: revisionNotes } })} disabled={actionMutation.isPending} data-testid="btn-confirm-revision">
              {actionMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
              Request Revision
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Counter Offer Dialog */}
      <Dialog open={counterOpen} onOpenChange={setCounterOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Send Counter Offer</DialogTitle></DialogHeader>
          <div className="space-y-3 text-sm">
            <div className="bg-muted/40 rounded p-3 border text-xs">
              <p className="font-medium mb-1 text-muted-foreground">Original proposal values</p>
              <div className="grid grid-cols-2 gap-x-4 gap-y-1">
                {proposal.amount && <span>Budget: <strong>{fmt(proposal.amount)}</strong></span>}
                {proposal.estimatedHours && <span>Hours: <strong>{proposal.estimatedHours}h</strong></span>}
                {proposal.paymentTerms && <span className="col-span-2">Terms: {proposal.paymentTerms}</span>}
                {proposal.tradeTerms && <span className="col-span-2">Trade terms: {proposal.tradeTerms}</span>}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Counter Budget ($)</Label>
                <Input type="number" value={counterAmount} onChange={e => setCounterAmount(e.target.value)} placeholder={proposal.amount || "0.00"} min="0" step="0.01" data-testid="input-counter-amount" />
              </div>
              <div>
                <Label className="text-xs">Counter Hours</Label>
                <Input type="number" value={counterHours} onChange={e => setCounterHours(e.target.value)} placeholder={proposal.estimatedHours || "e.g. 40"} min="0" step="0.5" data-testid="input-counter-hours" />
              </div>
            </div>
            <div>
              <Label className="text-xs">Counter Payment Terms</Label>
              <Input value={counterTerms} onChange={e => setCounterTerms(e.target.value)} placeholder={proposal.paymentTerms || "e.g. Net-30, 50% upfront"} data-testid="input-counter-terms" />
            </div>
            {proposal.tradeTerms && (
              <div>
                <Label className="text-xs">Counter Trade Terms</Label>
                <Input value={counterTradeTerms} onChange={e => setCounterTradeTerms(e.target.value)} placeholder={proposal.tradeTerms || "e.g. materials at cost"} data-testid="input-counter-trade-terms" />
              </div>
            )}
            <div>
              <Label className="text-xs">Explanation / Notes</Label>
              <Textarea value={counterNotes} onChange={e => setCounterNotes(e.target.value)} placeholder="Explain your counter offer..." rows={3} data-testid="textarea-counter-notes" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCounterOpen(false)}>Cancel</Button>
            <Button onClick={() => actionMutation.mutate({ action: "counter", body: { counterAmount: counterAmount ? parseFloat(counterAmount) : undefined, counterHours: counterHours ? parseFloat(counterHours) : undefined, counterTerms: counterTerms || undefined, counterTradeTerms: counterTradeTerms || undefined, notes: counterNotes } })} disabled={actionMutation.isPending || (!counterAmount && !counterHours && !counterTerms)} data-testid="btn-confirm-counter">
              {actionMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
              Send Counter Offer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Version Snapshot Dialog */}
      {selectedVersion && (
        <Dialog open={!!selectedVersion} onOpenChange={() => setSelectedVersion(null)}>
          <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Layers className="h-5 w-5 text-primary" />
                Proposal — Version {selectedVersion.version} Snapshot
              </DialogTitle>
              <p className="text-xs text-muted-foreground mt-1">{fmtDate(selectedVersion.createdAt)} · Read-only historical view</p>
            </DialogHeader>
            <div className="space-y-4 mt-2">
              {selectedVersion.changeNotes && (
                <div className="bg-muted/40 rounded p-3 text-sm italic text-muted-foreground border-l-2 border-primary/30">
                  Change notes: "{selectedVersion.changeNotes}"
                </div>
              )}
              {selectedVersion.snapshotJson && (
                <div className="space-y-3 text-sm">
                  {selectedVersion.snapshotJson.title && (
                    <div><p className="text-xs text-muted-foreground">Title</p><p className="font-medium">{selectedVersion.snapshotJson.title}</p></div>
                  )}
                  {selectedVersion.snapshotJson.amount && (
                    <div><p className="text-xs text-muted-foreground">Total Amount</p><p className="font-bold text-primary text-lg">{fmt(selectedVersion.snapshotJson.amount)}</p></div>
                  )}
                  {selectedVersion.snapshotJson.status && (
                    <div><p className="text-xs text-muted-foreground">Status at this version</p><ProposalBadge status={selectedVersion.snapshotJson.status} /></div>
                  )}
                  {selectedVersion.snapshotJson.scope_of_work && (
                    <div><p className="text-xs text-muted-foreground">Scope of Work</p><p className="whitespace-pre-wrap text-foreground/80">{selectedVersion.snapshotJson.scope_of_work}</p></div>
                  )}
                  {selectedVersion.snapshotJson.payment_terms && (
                    <div><p className="text-xs text-muted-foreground">Payment Terms</p><p className="whitespace-pre-wrap">{selectedVersion.snapshotJson.payment_terms}</p></div>
                  )}
                  {selectedVersion.snapshotJson.notes && (
                    <div><p className="text-xs text-muted-foreground">Notes</p><p>{selectedVersion.snapshotJson.notes}</p></div>
                  )}
                  <div className="pt-2 border-t">
                    <p className="text-xs text-muted-foreground mb-2">Full snapshot data:</p>
                    <pre className="text-xs bg-muted rounded p-3 overflow-x-auto whitespace-pre-wrap break-all">
                      {JSON.stringify(selectedVersion.snapshotJson, null, 2)}
                    </pre>
                  </div>
                </div>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setSelectedVersion(null)}>Close</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      <ConvertToContractDialog
        open={convertToContractOpen}
        onClose={() => setConvertToContractOpen(false)}
        proposal={proposal}
        onSuccess={() => {
          setConvertToContractOpen(false);
          queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals"] });
          queryClient.invalidateQueries({ queryKey: ["/api/contractor-contracts"] });
          onRefresh();
          toast({ title: "Contract created successfully" });
        }}
      />
    </Sheet>
    </>
  );
}

// ─── Template Tab with Industry/Trade Filtering ───────────────────────────────

const INDUSTRY_OPTIONS = [
  { value: "all", label: "All Industries" },
  { value: "general_construction", label: "General Construction" },
  { value: "electrical", label: "Electrical" },
  { value: "plumbing", label: "Plumbing" },
  { value: "hvac", label: "HVAC" },
  { value: "landscaping", label: "Landscaping" },
  { value: "roofing", label: "Roofing" },
  { value: "painting", label: "Painting" },
  { value: "flooring", label: "Flooring" },
  { value: "carpentry", label: "Carpentry" },
  { value: "masonry", label: "Masonry" },
  { value: "it_services", label: "IT / Tech Services" },
  { value: "consulting", label: "Consulting" },
  { value: "cleaning", label: "Cleaning Services" },
  { value: "other", label: "Other" },
];

const TEMPLATE_ACCENT_COLORS = [
  "bg-teal-100 border-teal-300",
  "bg-blue-100 border-blue-300",
  "bg-amber-100 border-amber-300",
  "bg-emerald-100 border-emerald-300",
  "bg-purple-100 border-purple-300",
  "bg-rose-100 border-rose-300",
];

function TemplateTabContent({
  templates, selectedTemplateId, onSelect
}: {
  templates: any[]; selectedTemplateId?: string; onSelect: (t: any) => void;
}) {
  const [industryFilter, setIndustryFilter] = useState("all");
  const [workTypeFilter, setWorkTypeFilter] = useState("all");
  const [searchFilter, setSearchFilter] = useState("");

  const allWorkTypes = Array.from(new Set(
    templates.map(t => t.workType || t.work_type).filter(Boolean)
  ));

  const filtered = templates.filter(t => {
    const matchIndustry = industryFilter === "all" || (t.industry || "").toLowerCase().includes(industryFilter.replace("_", " ").toLowerCase()) || (t.industry === industryFilter);
    const matchWorkType = workTypeFilter === "all" || (t.workType || t.work_type) === workTypeFilter;
    const matchSearch = !searchFilter || t.name?.toLowerCase().includes(searchFilter.toLowerCase()) || t.description?.toLowerCase().includes(searchFilter.toLowerCase());
    return matchIndustry && matchWorkType && matchSearch;
  });

  return (
    <div className="space-y-4">
      {/* Filter bar */}
      <div className="flex flex-wrap gap-2">
        <Input
          placeholder="Search templates..."
          value={searchFilter}
          onChange={e => setSearchFilter(e.target.value)}
          className="h-8 text-xs max-w-[180px]"
          data-testid="input-template-search"
        />
        <Select value={industryFilter} onValueChange={setIndustryFilter}>
          <SelectTrigger className="h-8 text-xs w-[160px]" data-testid="select-template-industry">
            <SelectValue placeholder="All Industries" />
          </SelectTrigger>
          <SelectContent>
            {INDUSTRY_OPTIONS.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
          </SelectContent>
        </Select>
        {allWorkTypes.length > 0 && (
          <Select value={workTypeFilter} onValueChange={setWorkTypeFilter}>
            <SelectTrigger className="h-8 text-xs w-[160px]" data-testid="select-template-work-type">
              <SelectValue placeholder="All Work Types" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Work Types</SelectItem>
              {allWorkTypes.map(wt => <SelectItem key={wt} value={wt}>{wt}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
      </div>

      {filtered.length === 0 ? (
        <div className="text-center py-10 border border-dashed rounded-lg">
          <Layers className="h-10 w-10 mx-auto mb-3 text-primary/30" />
          {templates.length === 0 ? (
            <>
              <p className="text-sm font-medium">No templates yet</p>
              <p className="text-xs text-muted-foreground mt-1">Create reusable proposal templates in Profile &amp; Branding → Templates</p>
            </>
          ) : (
            <>
              <p className="text-sm font-medium">No matching templates</p>
              <p className="text-xs text-muted-foreground mt-1">Try adjusting your filters</p>
            </>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {filtered.map((t: any, idx: number) => {
            const accentClass = TEMPLATE_ACCENT_COLORS[idx % TEMPLATE_ACCENT_COLORS.length];
            const isSelected = selectedTemplateId === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => onSelect(t)}
                className={cn(
                  "text-left rounded-lg border-2 overflow-hidden hover:shadow-md transition-all",
                  isSelected ? "border-primary shadow-md" : "border-border hover:border-primary/50"
                )}
                data-testid={`btn-template-${t.id}`}
              >
                {/* Visual thumbnail header */}
                <div className={cn("h-12 flex items-center justify-between px-3 border-b", accentClass)}>
                  <div className="flex items-center gap-2">
                    <Layers className="h-4 w-4 opacity-60" />
                    <span className="text-xs font-semibold truncate max-w-[120px]">{t.name}</span>
                  </div>
                  {isSelected && <CheckSquare className="h-4 w-4 text-primary shrink-0" />}
                </div>
                <div className="p-3 space-y-1.5">
                  {t.description && <p className="text-xs text-muted-foreground line-clamp-2">{t.description}</p>}
                  <div className="flex flex-wrap gap-1">
                    {(t.workType || t.work_type) && (
                      <span className="px-1.5 py-0.5 rounded-sm bg-primary/10 text-primary text-xs">{t.workType || t.work_type}</span>
                    )}
                    {t.industry && (
                      <span className="px-1.5 py-0.5 rounded-sm bg-secondary/40 text-secondary-foreground text-xs">{t.industry}</span>
                    )}
                    {t.template_type && (
                      <span className="px-1.5 py-0.5 rounded-sm bg-muted text-muted-foreground text-xs">{t.template_type}</span>
                    )}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ─── Proposal Builder ─────────────────────────────────────────────────────────

function contractorDisplayName(w: any): string {
  if (!w) return "";
  return (
    w.fullName || w.full_name ||
    `${w.firstName || w.first_name || ""} ${w.lastName || w.last_name || ""}`.trim() ||
    (w.id ? String(w.id).slice(0, 8) : "")
  );
}

function ProposalBuilder({
  open, onClose, proposal, isAdmin
}: {
  open: boolean; onClose: () => void; proposal?: Proposal | null; isAdmin: boolean;
}) {
  const { toast } = useToast();
  const { data: aiStatus } = useQuery<{ available: boolean; message: string }>({ queryKey: ["/api/ai/status"], staleTime: 30_000, retry: false });
  const [tab, setTab] = useState(() => {
    if (!proposal) return "intake";
    const VALID_BUILDER_TABS = ["intake", "template", "details", "work", "scope", "pricing", "terms", "attachments", "ai", "history", "preview"];
    const stored = localStorage.getItem("paylink.contractorHub.proposalBuilderTab");
    if (stored && VALID_BUILDER_TABS.includes(stored)) return stored;
    if (stored) localStorage.removeItem("paylink.contractorHub.proposalBuilderTab");
    return "details";
  });
  const [form, setForm] = useState<Partial<Proposal>>({});
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState("");
  const [aiAction, setAiAction] = useState("");
  const [showSendDialog, setShowSendDialog] = useState(false);
  const [sendEmailDraft, setSendEmailDraft] = useState("");

  const isNew = !proposal;
  const proposalId = proposal?.id;

  const { data: companies = [] } = useQuery<any[]>({ queryKey: ["/api/contractor-proposals/companies"] });
  const { data: templates = [] } = useQuery<any[]>({
    queryKey: ["/api/contractor-templates"],
    queryFn: async () => {
      const r = await fetch("/api/contractor-templates", { credentials: "include" });
      return r.ok ? r.json() : [];
    },
  });
  const { data: lineItems = [], refetch: refetchItems } = useQuery<LineItem[]>({
    queryKey: ["/api/contractor-proposals", proposalId, "line-items"],
    queryFn: async () => {
      if (!proposalId) return [];
      const r = await fetch(`/api/contractor-proposals/${proposalId}/line-items`, { credentials: "include" });
      return r.ok ? r.json() : [];
    },
    select: (data: any) => snakeToCamel(data) as LineItem[],
    enabled: !!proposalId,
  });
  const { data: events = [] } = useQuery<ProposalEvent[]>({
    queryKey: ["/api/contractor-proposals", proposalId, "events"],
    queryFn: async () => {
      if (!proposalId) return [];
      const r = await fetch(`/api/contractor-proposals/${proposalId}/events`, { credentials: "include" });
      return r.ok ? r.json() : [];
    },
    enabled: !!proposalId,
    select: (data: any) => snakeToCamel(data) as ProposalEvent[],
  });
  const { data: attachments = [], refetch: refetchAttachments } = useQuery<any[]>({
    queryKey: ["/api/contractor-proposals", proposalId, "attachments"],
    queryFn: async () => {
      if (!proposalId) return [];
      const r = await fetch(`/api/contractor-proposals/${proposalId}/attachments`, { credentials: "include" });
      return r.ok ? r.json() : [];
    },
    enabled: !!proposalId,
  });
  const { data: contractorBranding } = useQuery<any>({
    queryKey: ["/api/contractor-branding"],
    queryFn: async () => {
      const r = await fetch("/api/contractor-branding", { credentials: "include" });
      return r.ok ? r.json() : null;
    },
  });

  const { data: allWorkers = [] } = useQuery<any[]>({
    queryKey: ["/api/workers"],
    queryFn: async () => {
      const r = await fetch("/api/workers", { credentials: "include" });
      return r.ok ? r.json() : [];
    },
    enabled: isAdmin && isNew,
  });
  const current = { ...proposal, ...form };

  // Scoped to the selected company: a contractor from a different company must
  // never be selectable here, even though /api/workers can return contractors
  // across every company this admin can see. This is what previously let a
  // proposal silently resolve to an unrelated contractor (e.g. "LUX
  // Contractor") that had nothing to do with the company shown in the form.
  const selectedCompanyId = form.companyId ?? current.companyId ?? "";
  const contractorWorkers = allWorkers.filter((w: any) =>
    (w.workerType || w.worker_type) === "contractor" &&
    (!selectedCompanyId || (w.companyId || w.company_id) === selectedCompanyId)
  );
  const selectedContractorIsValid = !!form.contractorId && contractorWorkers.some((w: any) => w.id === form.contractorId);

  function handleBuilderTabChange(nextTab: string) {
    setTab(nextTab);
    if (proposal) localStorage.setItem("paylink.contractorHub.proposalBuilderTab", nextTab);
  }

  const saveMutation = useMutation({
    mutationFn: async (data: any) => {
      if (isNew && isAdmin) {
        // Revalidate immediately before send — the contractor must still be a
        // valid, in-scope-for-the-selected-company selection at submit time,
        // not just whenever it was originally picked.
        if (!data.contractorId || !contractorWorkers.some((w: any) => w.id === data.contractorId)) {
          throw new Error("Select a contractor that belongs to the chosen company before saving.");
        }
      }
      const res = isNew
        ? await apiRequest("POST", "/api/contractor-proposals", data)
        : await apiRequest("PATCH", `/api/contractor-proposals/${proposalId}`, data);
      return res.json();
    },
    onSuccess: (saved: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals"] });
      if (isNew) {
        // Show the authoritative, server-persisted identity — not just what
        // was selected in the form — so a mismatch between what was picked
        // and what was actually saved is impossible to miss.
        const savedContractorId = saved?.contractor_id ?? saved?.contractorId;
        const savedContractor = contractorWorkers.find((w: any) => w.id === savedContractorId);
        const contractorName = contractorDisplayName(savedContractor);
        const contractorEmail = savedContractor?.email;
        const companyName = companies.find((c: any) => c.id === (saved?.company_id ?? saved?.companyId))?.name;
        const proposalNumber = saved?.proposal_number ?? saved?.proposalNumber;
        const savedId = saved?.id as string | undefined;
        toast({
          title: "Proposal created",
          description: [
            proposalNumber,
            `Contractor: ${contractorName || "unknown"}${contractorEmail ? ` <${contractorEmail}>` : ""}`,
            companyName ? `Company: ${companyName}` : null,
            savedContractorId ? `Contractor ID: ${String(savedContractorId).slice(0, 8)}…` : null,
            savedId ? `Proposal ID: ${savedId.slice(0, 8)}…` : null,
          ].filter(Boolean).join(" · "),
        });
        onClose();
      } else {
        toast({ title: "Proposal saved" });
      }
    },
    onError: (e: any) => toast({ title: e?.message || "Save failed", variant: "destructive" }),
  });

  const actionMutation = useMutation({
    mutationFn: ({ action, body }: { action: string; body?: any }) =>
      apiRequest("POST", `/api/contractor-proposals/${proposalId}/${action}`, body || {}),
    onSuccess: (_data, vars) => {
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals"] });
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals", proposalId, "events"] });
      toast({ title: vars.action === "send" ? "Proposal marked as sent" : vars.action === "submit" ? "Proposal submitted for review" : "Done" });
    },
    onError: (e: any) => toast({ title: e?.message || "Action failed", variant: "destructive" }),
  });

  const addItemMutation = useMutation({
    mutationFn: (item: any) => apiRequest("POST", `/api/contractor-proposals/${proposalId}/line-items`, item),
    onSuccess: () => { refetchItems(); queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals"] }); },
    onError: (e: any) => toast({ title: e?.message || "Failed to add item", variant: "destructive" }),
  });

  const deleteItemMutation = useMutation({
    mutationFn: (itemId: string) => apiRequest("DELETE", `/api/proposal-line-items/${itemId}`),
    onSuccess: () => { refetchItems(); queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals"] }); },
  });

  const revisionMutation = useMutation({
    mutationFn: () => apiRequest("POST", `/api/contractor-proposals/${proposalId}/create-revision`),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals"] }); toast({ title: "New revision created" }); onClose(); },
    onError: (e: any) => toast({ title: e?.message || "Failed to create revision", variant: "destructive" }),
  });

  const resendEmailMutation = useMutation({
    mutationFn: () => apiRequest("POST", `/api/contractor-proposals/${proposalId}/resend-email`, {}),
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals", proposalId, "events"] });
      if (data?.emailStatus === "sent") {
        toast({ title: "Email resent", description: "The client notification was sent successfully." });
      } else if (data?.emailStatus === "failed") {
        toast({ title: "Resend failed", description: "Email delivery failed again. Check the client email address.", variant: "destructive" });
      } else {
        toast({ title: "No client email", description: "No client email is on file for this proposal.", variant: "destructive" });
      }
    },
    onError: (e: any) => toast({ title: e?.message || "Resend failed", variant: "destructive" }),
  });

  const [replyingToEventId, setReplyingToEventId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState("");
  const [replyNotifyClient, setReplyNotifyClient] = useState(true);

  const replyMutation = useMutation({
    mutationFn: ({ message, notifyClient }: { message: string; notifyClient: boolean }) =>
      apiRequest("POST", `/api/contractor-proposals/${proposalId}/reply`, { message, notifyClient }),
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals", proposalId, "events"] });
      setReplyingToEventId(null);
      setReplyText("");
      setReplyNotifyClient(true);
      if (data?.emailStatus === "sent") {
        toast({ title: "Reply sent", description: "Your reply was recorded and the client was notified by email." });
      } else if (data?.emailStatus === "failed") {
        toast({ title: "Reply recorded", description: "Reply saved, but the client email notification failed.", variant: "destructive" });
      } else {
        toast({ title: "Reply recorded", description: "Reply saved. No client email notification was sent." });
      }
    },
    onError: (e: any) => toast({ title: e?.message || "Failed to send reply", variant: "destructive" }),
  });

  function handleMarkSent() {
    const existingEmail = form.clientEmail ?? current.clientEmail ?? "";
    setSendEmailDraft(existingEmail);
    setShowSendDialog(true);
  }

  async function confirmSend() {
    const persistedEmail = proposal?.clientEmail ?? "";
    if (sendEmailDraft && sendEmailDraft !== persistedEmail) {
      try {
        await apiRequest("PATCH", `/api/contractor-proposals/${proposalId}`, { clientEmail: sendEmailDraft });
        setForm(f => ({ ...f, clientEmail: sendEmailDraft }));
        queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals"] });
      } catch (e: any) {
        toast({ title: "Failed to save email", description: e?.message || undefined, variant: "destructive" });
        return;
      }
    }
    setShowSendDialog(false);
    actionMutation.mutate({ action: "send" });
  }

  const canEdit = isNew || (
    isAdmin
      ? !["superseded", "archived", "converted_to_contract", "converted_to_invoice"].includes(proposal?.status || "") &&
        !(proposal?.contractorId && ["draft", "countered", "counteroffer_pending", "revision_requested"].includes(proposal?.status || ""))
      : ["draft", "revision_requested", "countered", "counteroffer_pending"].includes(proposal?.status || "draft")
  );
  const canSubmit = !isNew && !isAdmin && ["draft", "revision_requested", "countered", "counteroffer_pending"].includes(proposal?.status || "");
  const canSend = !isNew && isAdmin && ["draft", "internal_review", "submitted"].includes(proposal?.status || "");
  const canRevise = !isNew && isAdmin && ["approved", "sent", "viewed"].includes(proposal?.status || "");

  async function handleAi(action: string) {
    if (!proposalId) { toast({ title: "Save the proposal first before using AI" }); return; }
    setAiLoading(true); setAiAction(action); setAiResult("");
    try {
      const r = await fetch(`/api/contractor-proposals/${proposalId}/ai-assist`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, context: form.scopeOfWork || current.scopeOfWork }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.message);
      setAiResult(d.result || "");
    } catch (e: any) {
      toast({ title: e.message || "AI failed", variant: "destructive" });
    } finally { setAiLoading(false); }
  }

  function applyAiResult() {
    if (aiAction === "draft_scope" || aiAction === "improve_scope") setForm(f => ({ ...f, scopeOfWork: aiResult }));
    else if (aiAction === "suggest_exclusions") setForm(f => ({ ...f, exclusions: aiResult }));
    else if (aiAction === "suggest_assumptions") setForm(f => ({ ...f, assumptions: aiResult }));
    else if (aiAction === "suggest_payment_terms") setForm(f => ({ ...f, paymentTerms: aiResult }));
    else if (aiAction === "suggest_warranty") setForm(f => ({ ...f, warrantyNotes: aiResult }));
    else if (aiAction === "generate_summary") setForm(f => ({ ...f, aiGeneratedSummary: aiResult }));
    toast({ title: "Applied to proposal" });
    setAiResult("");
  }

  async function handleAiFillAll() {
    if (!proposalId) { toast({ title: "Save the proposal first before using AI" }); return; }
    setAiLoading(true); setAiAction("fill_all"); setAiResult("");
    try {
      const r = await fetch(`/api/contractor-proposals/${proposalId}/ai-assist`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "fill_all", context: form.description || current.description || form.scopeOfWork || "" }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.message);
      if (d.parsed && typeof d.parsed === "object") {
        const p = d.parsed;
        setForm(f => ({
          ...f,
          scopeOfWork: p.scopeOfWork || f.scopeOfWork,
          assumptions: p.assumptions || f.assumptions,
          exclusions: p.exclusions || f.exclusions,
          paymentTerms: p.paymentTerms || f.paymentTerms,
          warrantyNotes: p.warrantyNotes || f.warrantyNotes,
        }));
        toast({ title: "Proposal drafted — review and edit before sending" });
      } else {
        setAiResult(d.result || "");
        toast({ title: "AI returned text — review below and apply manually", variant: "destructive" });
      }
    } catch (e: any) {
      toast({ title: e.message || "AI failed", variant: "destructive" });
    } finally { setAiLoading(false); }
  }

  async function handleAiLineItems() {
    if (!proposalId) { toast({ title: "Save the proposal first" }); return; }
    setAiLoading(true); setAiAction("suggest_line_items");
    try {
      const r = await fetch(`/api/contractor-proposals/${proposalId}/ai-assist`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "suggest_line_items" }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.message);
      if (d.parsed && Array.isArray(d.parsed)) {
        for (const item of d.parsed.slice(0, 10)) {
          await apiRequest("POST", `/api/contractor-proposals/${proposalId}/line-items`, {
            name: item.name || "Item", description: item.description, category: item.category,
            quantity: item.quantity || 1, unit: item.unit, unitPrice: item.unitPrice || 0, aiGenerated: true,
          });
        }
        refetchItems();
        queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals"] });
        toast({ title: `${d.parsed.length} AI line items added` });
      } else {
        setAiResult(d.result); setAiAction("suggest_line_items_text");
      }
    } catch (e: any) { toast({ title: e.message || "AI failed", variant: "destructive" }); }
    finally { setAiLoading(false); }
  }

  async function handleAttachmentUpload(e: React.ChangeEvent<HTMLInputElement>) {
    if (!proposalId || !e.target.files?.[0]) return;
    const fd = new FormData();
    fd.append("file", e.target.files[0]);
    fd.append("attachmentType", "supporting_doc");
    try {
      const r = await fetch(`/api/contractor-proposals/${proposalId}/attachments`, {
        method: "POST", credentials: "include", body: fd,
      });
      if (!r.ok) throw new Error("Upload failed");
      refetchAttachments();
      toast({ title: "File attached" });
    } catch { toast({ title: "Upload failed", variant: "destructive" }); }
  }

  const subtotal = lineItems.filter(i => i.selected).reduce((s, i) => s + parseFloat(i.lineTotal ?? "0"), 0);
  const tax = parseFloat(current.taxAmount ?? "0");
  const discount = parseFloat(current.discountAmount ?? "0");
  const total = subtotal + tax - discount;

  return (
    <>
    <Dialog open={showSendDialog} onOpenChange={setShowSendDialog}>
      <DialogContent data-testid="dialog-mark-sent">
        <DialogHeader>
          <DialogTitle>Mark Proposal as Sent</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className="space-y-3">
            {!sendEmailDraft && (
              <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-700 p-3 text-sm text-amber-800 dark:text-amber-300">
                <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                <span>No client email is set. The proposal status will be updated, but <strong>no notification email will be sent</strong> to the client.</span>
              </div>
            )}
            <div className="space-y-1">
              <Label className="text-sm">{sendEmailDraft ? "Client email" : "Add a client email (optional)"}</Label>
              <Input
                type="email"
                placeholder="client@example.com"
                value={sendEmailDraft}
                onChange={e => setSendEmailDraft(e.target.value)}
                data-testid="input-send-email-override"
              />
              <p className="text-xs text-muted-foreground">{sendEmailDraft ? "Edit to update the client email before sending." : "If provided, it will be saved and a notification will be sent."}</p>
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setShowSendDialog(false)} data-testid="btn-cancel-mark-sent">Cancel</Button>
          <Button onClick={confirmSend} disabled={actionMutation.isPending} data-testid="btn-confirm-mark-sent">
            {actionMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
            Mark as Sent
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Sheet open={open} onOpenChange={() => onClose()}>
      <SheetContent side="right" className="!w-screen !max-w-none h-screen p-0 flex flex-col" data-testid="sheet-proposal-editor">
      <ProposalErrorBoundary>
        <SheetHeader className="px-3 sm:px-6 py-3 border-b shrink-0">
          {/* On a phone the title and the actions can't share one row: the actions
              wrap below the title so Submit for Review is never pushed off-screen. */}
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <div className="flex items-center gap-3 min-w-0 flex-1">
              <SheetTitle className="text-base truncate">
                {isNew ? "New Proposal" : proposal?.proposalNumber || "Proposal"}
              </SheetTitle>
              {proposal && <><ProposalBadge status={proposal.status} />{proposal.status === "sent" && <EmailStatusBadge notes={proposal.lastSentEventNotes} />}</>}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 max-w-full">
              {canEdit && (() => {
                const isDraftOrNew = isNew || !proposal?.status || proposal.status === "draft";
                // A new admin-created proposal cannot be saved without an
                // authoritative, in-scope contractor selection — no silent
                // fallback to whatever contractor happened to be selected.
                const blockedByMissingContractor = isNew && isAdmin && !selectedContractorIsValid;
                return (
                  <Button
                    size="sm"
                    onClick={() => saveMutation.mutate({
                      ...form,
                      ...(isDraftOrNew ? { status: "draft" } : {}),
                      issueDate: form.issueDate || current.issueDate || new Date().toISOString().split("T")[0],
                      companyId: form.companyId || current.companyId,
                    })}
                    disabled={saveMutation.isPending || blockedByMissingContractor}
                    title={blockedByMissingContractor ? "Select a company and a contractor that belongs to it first" : undefined}
                    data-testid="btn-save-proposal"
                  >
                    {saveMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
                    {isDraftOrNew ? "Save Draft" : "Save"}
                  </Button>
                );
              })()}
              {canSubmit && (
                <Button size="sm" variant="outline" onClick={() => actionMutation.mutate({ action: "submit" })} disabled={actionMutation.isPending} data-testid="btn-submit-proposal">
                  {actionMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Send className="h-4 w-4 mr-1" />}
                  Submit for Review
                </Button>
              )}
              {canSend && (
                <Button size="sm" variant="outline" onClick={handleMarkSent} disabled={actionMutation.isPending} data-testid="btn-send-proposal">
                  {actionMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Send className="h-4 w-4 mr-1" />}
                  Mark Sent
                </Button>
              )}
              {canRevise && (
                <Button size="sm" variant="outline" onClick={() => revisionMutation.mutate()} data-testid="btn-create-revision">
                  <RotateCcw className="h-4 w-4 mr-1" /> Create Revision
                </Button>
              )}
              <Button size="sm" variant="ghost" className="h-8 w-8 p-0 text-muted-foreground hover:text-foreground" onClick={() => onClose()} data-testid="btn-close-proposal-editor" aria-label="Close">
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </SheetHeader>

        <Tabs value={tab} onValueChange={handleBuilderTabChange} className="flex flex-col flex-1 min-h-0">
          <TabsList className="shrink-0 w-full rounded-none border-b bg-transparent h-auto p-0 justify-start gap-0 overflow-x-auto">
            {[
              { value: "intake", label: "Intake" },
              { value: "template", label: "Template" },
              { value: "details", label: "Details" },
              { value: "work", label: "Work Details" },
              { value: "scope", label: "Scope" },
              { value: "pricing", label: "Pricing" },
              { value: "terms", label: "Terms" },
              { value: "attachments", label: "Attachments" },
              { value: "ai", label: "AI Assist" },
              { value: "history", label: "History" },
              { value: "preview", label: "Preview" },
            ].map(t => (
              <TabsTrigger key={t.value} value={t.value}
                className="shrink-0 rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent px-4 py-2.5 text-sm"
                data-testid={`tab-proposal-${t.value}`}>
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>

          <ScrollArea className="flex-1">
            {/* ── Intake Questionnaire Tab ── */}
            <TabsContent value="intake" className="m-0 p-6 space-y-6">
              <div>
                <h3 className="font-semibold text-sm">Proposal Intake Questionnaire</h3>
                <p className="text-xs text-muted-foreground mt-0.5">Answer a few questions to help scope and classify this proposal correctly before building it out.</p>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label className="text-xs font-medium">Cost Center / Job Code</Label>
                  <Input
                    placeholder="e.g. CC-2024-001 or General"
                    value={form.costCenter || ""}
                    onChange={e => setForm(f => ({ ...f, costCenter: e.target.value }))}
                    className="mt-1"
                    data-testid="input-cost-center"
                  />
                  <p className="text-xs text-muted-foreground mt-1">Used for job costing and internal reporting</p>
                </div>
                <div>
                  <Label className="text-xs font-medium">Project Classification</Label>
                  <Select value={form.projectClass || ""} onValueChange={v => setForm(f => ({ ...f, projectClass: v }))}>
                    <SelectTrigger className="mt-1" data-testid="select-project-class">
                      <SelectValue placeholder="Select classification" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="new_construction">New Construction</SelectItem>
                      <SelectItem value="renovation">Renovation / Remodel</SelectItem>
                      <SelectItem value="maintenance">Maintenance & Repair</SelectItem>
                      <SelectItem value="service">Service Call</SelectItem>
                      <SelectItem value="consulting">Consulting / Advisory</SelectItem>
                      <SelectItem value="inspection">Inspection / Assessment</SelectItem>
                      <SelectItem value="installation">Installation</SelectItem>
                      <SelectItem value="other">Other</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-xs font-medium">Labor vs. Materials Split</Label>
                  <Select value={form.laborMaterialsSplit || ""} onValueChange={v => setForm(f => ({ ...f, laborMaterialsSplit: v }))}>
                    <SelectTrigger className="mt-1" data-testid="select-labor-materials-split">
                      <SelectValue placeholder="Estimated split" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="labor_only">Labor Only (100% / 0%)</SelectItem>
                      <SelectItem value="labor_heavy">Labor Heavy (70% / 30%)</SelectItem>
                      <SelectItem value="balanced">Balanced (50% / 50%)</SelectItem>
                      <SelectItem value="materials_heavy">Materials Heavy (30% / 70%)</SelectItem>
                      <SelectItem value="materials_only">Materials Only (0% / 100%)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-xs font-medium">Urgency / Priority</Label>
                  <Select value={form.urgency || ""} onValueChange={v => setForm(f => ({ ...f, urgency: v }))}>
                    <SelectTrigger className="mt-1" data-testid="select-urgency">
                      <SelectValue placeholder="Select urgency" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="emergency">Emergency (ASAP)</SelectItem>
                      <SelectItem value="urgent">Urgent (&lt; 1 week)</SelectItem>
                      <SelectItem value="standard">Standard (1–4 weeks)</SelectItem>
                      <SelectItem value="flexible">Flexible (&gt; 1 month)</SelectItem>
                      <SelectItem value="future">Future / Planning Only</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-xs font-medium">Estimated Start Date</Label>
                  <Input
                    type="date"
                    value={form.estimatedStartDate || ""}
                    onChange={e => setForm(f => ({ ...f, estimatedStartDate: e.target.value }))}
                    className="mt-1"
                    data-testid="input-estimated-start"
                  />
                </div>
                <div>
                  <Label className="text-xs font-medium">Estimated Completion Date</Label>
                  <Input
                    type="date"
                    value={form.estimatedEndDate || ""}
                    onChange={e => setForm(f => ({ ...f, estimatedEndDate: e.target.value }))}
                    className="mt-1"
                    data-testid="input-estimated-end"
                  />
                </div>
              </div>
              <div>
                <Label className="text-xs font-medium">Site / Location Notes</Label>
                <Textarea
                  placeholder="Address, access instructions, safety notes, special conditions..."
                  value={form.siteNotes || ""}
                  onChange={e => setForm(f => ({ ...f, siteNotes: e.target.value }))}
                  className="mt-1"
                  rows={3}
                  data-testid="textarea-site-notes"
                />
              </div>
              <div>
                <Label className="text-xs font-medium">Client Requirements / Special Instructions</Label>
                <Textarea
                  placeholder="Any specific requirements, certifications needed, union requirements, insurance minimums..."
                  value={form.clientRequirements || ""}
                  onChange={e => setForm(f => ({ ...f, clientRequirements: e.target.value }))}
                  className="mt-1"
                  rows={3}
                  data-testid="textarea-client-requirements"
                />
              </div>
              <div className="pt-2">
                <Button onClick={() => setTab("template")} data-testid="btn-intake-next">
                  Continue to Template Selection <ChevronRight className="h-4 w-4 ml-1" />
                </Button>
              </div>
            </TabsContent>

            {/* ── Template Tab ── */}
            <TabsContent value="template" className="m-0 p-6 space-y-4">
              <div>
                <h3 className="font-semibold text-sm mb-1">Start from a Template</h3>
                <p className="text-xs text-muted-foreground">Choose a template to pre-fill scope, terms, and pricing structure. You can still edit everything after applying.</p>
              </div>
              <TemplateTabContent
                templates={templates}
                selectedTemplateId={form.templateId ?? current.templateId}
                onSelect={t => {
                  // Parse bodyJson to extract template line items for pre-population
                  let templateLineItems: any[] = [];
                  try {
                    const body = typeof t.bodyJson === "string" ? JSON.parse(t.bodyJson) : (t.body_json ? (typeof t.body_json === "string" ? JSON.parse(t.body_json) : t.body_json) : null);
                    if (Array.isArray(body?.lineItems)) templateLineItems = body.lineItems;
                    else if (Array.isArray(body?.line_items)) templateLineItems = body.line_items;
                  } catch {}
                  setForm(f => ({
                    ...f,
                    templateId: t.id,
                    title: f.title || t.name,
                    // The API returns raw snake_case; support both camelCase (snakeToCamel) and snake_case
                    scopeOfWork: f.scopeOfWork || t.defaultScopeTemplate || t.default_scope_template || t.scopeTemplate || t.scope_template,
                    paymentTerms: f.paymentTerms || t.defaultPaymentTerms || t.default_payment_terms || t.paymentTermsTemplate || t.payment_terms_template,
                    assumptions: f.assumptions || t.defaultAssumptions || t.default_assumptions || t.assumptionsTemplate || t.assumptions_template,
                    exclusions: f.exclusions || t.defaultExclusions || t.default_exclusions || t.exclusionsTemplate || t.exclusions_template,
                    workType: f.workType || t.workType || t.work_type,
                    ...(templateLineItems.length > 0 && { templateLineItems }),
                  }));
                  toast({ title: `Template "${t.name}" applied${templateLineItems.length > 0 ? ` · ${templateLineItems.length} line item${templateLineItems.length !== 1 ? "s" : ""} pre-loaded` : ""}` });
                  setTab("details");
                }}
              />
            </TabsContent>

            {/* ── Details Tab ── */}
            <TabsContent value="details" className="m-0 p-6 space-y-4">
              {/* Counteroffer banner in editor — shown to contractor when admin has countered */}
              {!isNew && !isAdmin && proposal?.status === "countered" && (
                <div className="flex gap-3 rounded-lg border border-violet-300 bg-violet-50 dark:bg-violet-950/30 p-4" data-testid="banner-countered-builder">
                  <HandshakeIcon className="h-5 w-5 text-violet-600 shrink-0 mt-0.5" />
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold text-violet-800 dark:text-violet-300 text-sm">Counteroffer Received — Edit &amp; Resubmit</p>
                    {(proposal as any)?.counterofferNotes || (proposal as any)?.counteroffer_notes ? (
                      <p className="text-sm text-violet-700 dark:text-violet-400 mt-1 whitespace-pre-wrap">
                        {(proposal as any).counterofferNotes || (proposal as any).counteroffer_notes}
                      </p>
                    ) : (
                      <p className="text-sm text-violet-700 dark:text-violet-400 mt-1">
                        Update your proposal below and click <strong>Resubmit</strong> when ready.
                      </p>
                    )}
                  </div>
                </div>
              )}
              {/* Revision requested banner — shows what admin asked contractor to fix */}
              {!isNew && !isAdmin && proposal?.status === "revision_requested" && (
                <div className="flex gap-3 rounded-lg border border-orange-300 bg-orange-50 dark:bg-orange-950/30 p-4" data-testid="banner-revision-notes-builder">
                  <RotateCcw className="h-5 w-5 text-orange-600 shrink-0 mt-0.5" />
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold text-orange-800 dark:text-orange-300 text-sm">Revision Requested</p>
                    {(proposal as any)?.rejectionReason ? (
                      <p className="text-sm text-orange-700 dark:text-orange-400 mt-1 whitespace-pre-wrap">{(proposal as any).rejectionReason}</p>
                    ) : (
                      <p className="text-sm text-orange-700 dark:text-orange-400 mt-1">Please update your proposal and resubmit for review.</p>
                    )}
                  </div>
                </div>
              )}
              <div className="grid grid-cols-2 gap-4">
                <div className="col-span-2">
                  <Label>Proposal Title *</Label>
                  <Input value={form.title ?? current.title ?? ""} onChange={e => setForm(f => ({ ...f, title: e.target.value }))}
                    placeholder="e.g. Kitchen Remodel — 123 Main St" disabled={!canEdit} data-testid="input-proposal-title" />
                </div>
                {isAdmin && isNew && (
                  <div className="col-span-2">
                    <Label>Client / Company <span className="text-destructive">*</span></Label>
                    <Select
                      value={selectedCompanyId}
                      onValueChange={v => setForm(f => ({
                        ...f,
                        companyId: v,
                        // Clear contractor + recipient state together — a
                        // contractor (and any client name/email typed against
                        // the old company) must never silently carry over
                        // into a different company's proposal.
                        contractorId: "",
                        clientName: "",
                        clientEmail: "",
                      }))}
                      disabled={!canEdit}
                    >
                      <SelectTrigger data-testid="select-proposal-company"><SelectValue placeholder="Select company" /></SelectTrigger>
                      <SelectContent>{companies.map((c: any) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground mt-1">Changing company clears the contractor selection below.</p>
                  </div>
                )}
                {isAdmin && isNew && (
                  <div className="col-span-2">
                    <Label>Contractor <span className="text-destructive">*</span></Label>
                    <Select
                      value={selectedContractorIsValid ? (form.contractorId as string) : ""}
                      onValueChange={v => setForm(f => ({ ...f, contractorId: v }))}
                      disabled={!canEdit || !selectedCompanyId}
                    >
                      <SelectTrigger data-testid="select-proposal-contractor">
                        <SelectValue placeholder={selectedCompanyId ? "Select contractor to create on behalf of…" : "Select a company first…"} />
                      </SelectTrigger>
                      <SelectContent>
                        {contractorWorkers.length === 0
                          ? <SelectItem value="_none" disabled>No contractors found for this company</SelectItem>
                          : contractorWorkers.map((w: any) => (
                              <SelectItem key={w.id} value={w.id}>{contractorDisplayName(w)}</SelectItem>
                            ))
                        }
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground mt-1">Only contractors belonging to the selected company are shown. Select the contractor this proposal will be created on behalf of.</p>
                  </div>
                )}
                <div>
                  <Label>Issue Date</Label>
                  <Input type="date" value={form.issueDate ?? current.issueDate ?? ""} onChange={e => setForm(f => ({ ...f, issueDate: e.target.value }))} disabled={!canEdit} data-testid="input-proposal-issue-date" />
                </div>
                <div>
                  <Label>Expiration Date</Label>
                  <Input type="date" value={form.expirationDate ?? current.expirationDate ?? ""} onChange={e => setForm(f => ({ ...f, expirationDate: e.target.value }))} disabled={!canEdit} data-testid="input-proposal-exp-date" />
                </div>
                <div>
                  <Label>Estimator / Salesperson</Label>
                  <Input value={form.estimatorName ?? current.estimatorName ?? ""} onChange={e => setForm(f => ({ ...f, estimatorName: e.target.value }))} placeholder="Estimator name" disabled={!canEdit} data-testid="input-estimator" />
                </div>
                <div>
                  <Label>Currency</Label>
                  <Select value={form.currency ?? current.currency ?? "USD"} onValueChange={v => setForm(f => ({ ...f, currency: v }))} disabled={!canEdit}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="USD">USD ($)</SelectItem><SelectItem value="CAD">CAD</SelectItem><SelectItem value="EUR">EUR (€)</SelectItem></SelectContent>
                  </Select>
                </div>
                <div className="col-span-2">
                  <Label>Project Description</Label>
                  <Textarea value={form.description ?? current.description ?? ""} onChange={e => setForm(f => ({ ...f, description: e.target.value }))}
                    placeholder="Brief project overview..." rows={3} disabled={!canEdit} data-testid="textarea-description" />
                </div>
                <div>
                  <Label>Client Contact Name</Label>
                  <Input value={form.clientName ?? current.clientName ?? ""} onChange={e => setForm(f => ({ ...f, clientName: e.target.value }))}
                    placeholder="e.g. Jane Smith" disabled={!canEdit} data-testid="input-client-name" />
                  <p className="text-xs text-muted-foreground mt-1">Used when emailing the proposal</p>
                </div>
                <div>
                  <Label>Client Email</Label>
                  <Input type="email" value={form.clientEmail ?? current.clientEmail ?? ""} onChange={e => setForm(f => ({ ...f, clientEmail: e.target.value }))}
                    placeholder="client@example.com" disabled={!canEdit} data-testid="input-client-email" />
                  <p className="text-xs text-muted-foreground mt-1">A direct link will be emailed when marked as sent</p>
                </div>
                <div className="col-span-2">
                  <Label>Client Message (cover note)</Label>
                  <Textarea value={form.clientMessage ?? current.clientMessage ?? ""} onChange={e => setForm(f => ({ ...f, clientMessage: e.target.value }))}
                    placeholder="Personalized message to include with the proposal..." rows={2} disabled={!canEdit} data-testid="textarea-client-message" />
                </div>
                {!isNew && (
                  <div className="col-span-2">
                    <Label>Internal Notes</Label>
                    <Textarea value={form.internalNotes ?? current.internalNotes ?? ""} onChange={e => setForm(f => ({ ...f, internalNotes: e.target.value }))}
                      placeholder="Internal notes (not shown to client)..." rows={2} data-testid="textarea-internal-notes" />
                  </div>
                )}
              </div>
            </TabsContent>

            {/* ── Work Details Tab ── */}
            <TabsContent value="work" className="m-0 p-6 space-y-5">
              <div>
                <h3 className="font-semibold text-sm mb-1 flex items-center gap-2"><Briefcase className="h-4 w-4 text-primary" /> Work Classification</h3>
                <p className="text-xs text-muted-foreground mb-3">Define the nature of the work for accurate quoting, reporting, and compliance.</p>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label>Work Type</Label>
                  <Select value={form.workType ?? current.workType ?? ""} onValueChange={v => setForm(f => ({ ...f, workType: v }))} disabled={!canEdit}>
                    <SelectTrigger data-testid="select-work-type"><SelectValue placeholder="Select type" /></SelectTrigger>
                    <SelectContent>
                      {["residential","commercial","industrial","renovation","new_construction","maintenance","consulting","other"].map(v => (
                        <SelectItem key={v} value={v}>{v.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase())}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Payment Structure</Label>
                  <Select value={form.paymentType ?? current.paymentType ?? ""} onValueChange={v => setForm(f => ({ ...f, paymentType: v }))} disabled={!canEdit}>
                    <SelectTrigger data-testid="select-payment-type"><SelectValue placeholder="Select structure" /></SelectTrigger>
                    <SelectContent>
                      {[
                        { v: "fixed_price", l: "Fixed Price" },
                        { v: "hourly", l: "Hourly Rate" },
                        { v: "milestone", l: "Milestone-Based" },
                        { v: "time_and_materials", l: "Time & Materials" },
                        { v: "cost_plus", l: "Cost Plus" },
                        { v: "trade", l: "Trade / Non-Cash" },
                      ].map(o => <SelectItem key={o.v} value={o.v}>{o.l}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Estimated Hours</Label>
                  <Input type="number" min="0" step="0.5"
                    value={form.estimatedHours ?? current.estimatedHours ?? ""}
                    onChange={e => setForm(f => ({ ...f, estimatedHours: e.target.value }))}
                    placeholder="0.0" disabled={!canEdit} data-testid="input-estimated-hours" />
                </div>
                <div>
                  <Label>Estimated Labor Budget ($)</Label>
                  <Input type="number" min="0" step="0.01"
                    value={form.estimatedLaborBudget ?? current.estimatedLaborBudget ?? ""}
                    onChange={e => setForm(f => ({ ...f, estimatedLaborBudget: e.target.value }))}
                    placeholder="0.00" disabled={!canEdit} data-testid="input-labor-budget" />
                </div>
              </div>
              <Separator />
              <div>
                <h3 className="font-semibold text-sm mb-1 flex items-center gap-2"><ArrowUpDown className="h-4 w-4 text-primary" /> Trade / Non-Cash Compensation</h3>
                <p className="text-xs text-muted-foreground mb-3">If part of the compensation is non-cash (barter, trade, goods), specify it here.</p>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label>Trade Offered (what client provides)</Label>
                    <Input value={form.tradeOffered ?? current.tradeOffered ?? ""}
                      onChange={e => setForm(f => ({ ...f, tradeOffered: e.target.value }))}
                      placeholder="e.g. Equipment, Materials, Services" disabled={!canEdit} data-testid="input-trade-offered" />
                  </div>
                  <div>
                    <Label>Trade Value ($)</Label>
                    <Input type="number" min="0" step="0.01"
                      value={form.tradeValue ?? current.tradeValue ?? ""}
                      onChange={e => setForm(f => ({ ...f, tradeValue: e.target.value }))}
                      placeholder="0.00" disabled={!canEdit} data-testid="input-trade-value" />
                  </div>
                  <div className="col-span-2">
                    <Label>Trade Terms & Conditions</Label>
                    <Textarea value={form.tradeTerms ?? current.tradeTerms ?? ""}
                      onChange={e => setForm(f => ({ ...f, tradeTerms: e.target.value }))}
                      placeholder="Describe the trade arrangement, delivery timeline, quality standards..." rows={3}
                      disabled={!canEdit} data-testid="textarea-trade-terms" />
                  </div>
                </div>
              </div>
            </TabsContent>

            {/* ── Scope Tab ── */}
            <TabsContent value="scope" className="m-0 p-6 space-y-4">
              <div className="space-y-4">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <Label>Scope of Work</Label>
                    <Button size="sm" variant="ghost" onClick={() => handleAi("improve_scope")} disabled={aiLoading || !canEdit} className="text-xs text-primary" data-testid="btn-ai-improve-scope">
                      <Sparkles className="h-3 w-3 mr-1" /> AI Improve
                    </Button>
                  </div>
                  <Textarea value={form.scopeOfWork ?? current.scopeOfWork ?? ""} onChange={e => setForm(f => ({ ...f, scopeOfWork: e.target.value }))}
                    placeholder="Describe all work to be performed in detail..." rows={6} disabled={!canEdit} data-testid="textarea-scope" />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <Label>Assumptions</Label>
                    <Button size="sm" variant="ghost" onClick={() => handleAi("suggest_assumptions")} disabled={aiLoading || !canEdit} className="text-xs text-primary" data-testid="btn-ai-assumptions">
                      <Sparkles className="h-3 w-3 mr-1" /> AI Suggest
                    </Button>
                  </div>
                  <Textarea value={form.assumptions ?? current.assumptions ?? ""} onChange={e => setForm(f => ({ ...f, assumptions: e.target.value }))}
                    placeholder="Project assumptions..." rows={4} disabled={!canEdit} data-testid="textarea-assumptions" />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <Label>Exclusions</Label>
                    <Button size="sm" variant="ghost" onClick={() => handleAi("suggest_exclusions")} disabled={aiLoading || !canEdit} className="text-xs text-primary" data-testid="btn-ai-exclusions">
                      <Sparkles className="h-3 w-3 mr-1" /> AI Suggest
                    </Button>
                  </div>
                  <Textarea value={form.exclusions ?? current.exclusions ?? ""} onChange={e => setForm(f => ({ ...f, exclusions: e.target.value }))}
                    placeholder="Items not included in this proposal..." rows={4} disabled={!canEdit} data-testid="textarea-exclusions" />
                </div>
                <div>
                  <Label>Allowances</Label>
                  <Textarea value={form.allowances ?? current.allowances ?? ""} onChange={e => setForm(f => ({ ...f, allowances: e.target.value }))}
                    placeholder="Budget allowances included in pricing..." rows={2} disabled={!canEdit} data-testid="textarea-allowances" />
                </div>
                <div>
                  <Label>Schedule / Estimated Duration</Label>
                  <Textarea value={form.scheduleNotes ?? current.scheduleNotes ?? ""} onChange={e => setForm(f => ({ ...f, scheduleNotes: e.target.value }))}
                    placeholder="Project timeline, start date, estimated completion..." rows={2} disabled={!canEdit} data-testid="textarea-schedule" />
                </div>
              </div>
            </TabsContent>

            {/* ── Pricing Tab ── */}
            <TabsContent value="pricing" className="m-0 p-6">
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="font-medium text-sm">Line Items</h3>
                  {canEdit && (
                    <div className="flex gap-2">
                      <Button size="sm" variant="outline" onClick={handleAiLineItems} disabled={aiLoading || !proposalId} data-testid="btn-ai-line-items">
                        {aiLoading && aiAction === "suggest_line_items" ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Sparkles className="h-4 w-4 mr-1" />}
                        AI Suggest Items
                      </Button>
                      <Button size="sm" onClick={() => {
                        if (!proposalId) { toast({ title: "Save the proposal first" }); return; }
                        addItemMutation.mutate({ name: "New Item", quantity: 1, unitPrice: 0 });
                      }} data-testid="btn-add-line-item">
                        <Plus className="h-4 w-4 mr-1" /> Add Item
                      </Button>
                    </div>
                  )}
                </div>

                {lineItems.length === 0 && (
                  <div className="text-center py-8 text-muted-foreground border border-dashed rounded-lg">
                    <FileText className="h-8 w-8 mx-auto mb-2 opacity-40" />
                    <p className="text-sm">No line items yet. Add items or use AI to suggest pricing.</p>
                  </div>
                )}

                <div className="space-y-2">
                  {lineItems.map(item => (
                    <LineItemRow key={item.id} item={item} canEdit={canEdit} onDelete={() => deleteItemMutation.mutate(item.id)} onRefresh={refetchItems} />
                  ))}
                </div>

                <Separator />
                <div className="space-y-2 max-w-xs ml-auto">
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Subtotal</span>
                    <span>{fmt(subtotal)}</span>
                  </div>
                  <div className="flex items-center gap-2 text-sm">
                    <span className="text-muted-foreground">Tax ($)</span>
                    <Input type="number" className="h-7 w-24 text-right" value={form.taxAmount ?? current.taxAmount ?? ""}
                      onChange={e => setForm(f => ({ ...f, taxAmount: e.target.value }))} disabled={!canEdit} placeholder="0.00" data-testid="input-tax" />
                  </div>
                  <div className="flex items-center gap-2 text-sm">
                    <span className="text-muted-foreground">Discount ($)</span>
                    <Input type="number" className="h-7 w-24 text-right" value={form.discountAmount ?? current.discountAmount ?? ""}
                      onChange={e => setForm(f => ({ ...f, discountAmount: e.target.value }))} disabled={!canEdit} placeholder="0.00" data-testid="input-discount" />
                  </div>
                  <Separator />
                  <div className="flex justify-between font-semibold">
                    <span>Total</span>
                    <span className="text-primary">{fmt(total)}</span>
                  </div>
                </div>
              </div>
            </TabsContent>

            {/* ── Terms Tab ── */}
            <TabsContent value="terms" className="m-0 p-6 space-y-4">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <Label>Payment Terms</Label>
                  <Button size="sm" variant="ghost" onClick={() => handleAi("suggest_payment_terms")} disabled={aiLoading || !canEdit} className="text-xs text-primary" data-testid="btn-ai-payment-terms">
                    <Sparkles className="h-3 w-3 mr-1" /> AI Suggest
                  </Button>
                </div>
                <Textarea value={form.paymentTerms ?? current.paymentTerms ?? ""} onChange={e => setForm(f => ({ ...f, paymentTerms: e.target.value }))}
                  placeholder="e.g. 30% deposit upon acceptance, 40% at project midpoint, 30% upon completion..." rows={4} disabled={!canEdit} data-testid="textarea-payment-terms" />
              </div>
              <div>
                <Label>Warranty / Guarantee</Label>
                <Textarea value={form.warrantyNotes ?? current.warrantyNotes ?? ""} onChange={e => setForm(f => ({ ...f, warrantyNotes: e.target.value }))}
                  placeholder="Warranty terms, coverage period, exclusions..." rows={3} disabled={!canEdit} data-testid="textarea-warranty" />
              </div>
              <div>
                <Label>Materials</Label>
                <Textarea value={form.materials ?? current.materials ?? ""} onChange={e => setForm(f => ({ ...f, materials: e.target.value }))}
                  placeholder="Key materials, brands, specifications..." rows={3} disabled={!canEdit} data-testid="textarea-materials" />
              </div>
              <div>
                <Label>Change Order Terms</Label>
                <Textarea value={form.changeOrderTerms ?? current.changeOrderTerms ?? ""} onChange={e => setForm(f => ({ ...f, changeOrderTerms: e.target.value }))}
                  placeholder="Terms for changes outside original scope..." rows={3} disabled={!canEdit} data-testid="textarea-change-order-terms" />
              </div>
              <div>
                <Label>Additional Notes</Label>
                <Textarea value={form.notes ?? current.notes ?? ""} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))}
                  placeholder="Any additional notes or terms..." rows={2} disabled={!canEdit} data-testid="textarea-notes" />
              </div>
            </TabsContent>

            {/* ── Attachments Tab ── */}
            <TabsContent value="attachments" className="m-0 p-6 space-y-4">
              {canEdit && (
                <label className="flex flex-col items-center justify-center border-2 border-dashed rounded-lg p-6 cursor-pointer hover:border-primary/50 transition-colors" data-testid="upload-attachment">
                  <Upload className="h-8 w-8 text-muted-foreground mb-2" />
                  <p className="text-sm text-muted-foreground">Drop files here or click to upload</p>
                  <p className="text-xs text-muted-foreground mt-1">PDFs, Word docs, and images (JPG, PNG, GIF, SVG, WebP) — up to 10MB</p>
                  <input type="file" className="hidden" accept=".pdf,.doc,.docx,.png,.jpg,.jpeg,.gif,.svg,.webp"
                    onChange={handleAttachmentUpload} disabled={!proposalId} />
                </label>
              )}
              {attachments.length === 0 ? (
                <p className="text-center text-muted-foreground text-sm py-4">No attachments yet.</p>
              ) : (
                <div className="space-y-2">
                  {attachments.map((att: any) => (
                    <div key={att.id} className="flex items-center justify-between p-3 border rounded-lg">
                      <div className="flex items-center gap-3">
                        <Paperclip className="h-4 w-4 text-muted-foreground" />
                        <div>
                          <p className="text-sm font-medium">{att.file_name}</p>
                          <p className="text-xs text-muted-foreground capitalize">{att.attachment_type?.replace(/_/g, " ")}</p>
                        </div>
                      </div>
                      <div className="flex gap-2">
                        <Button size="sm" variant="ghost" asChild>
                          <a href={att.file_path?.startsWith("/") ? att.file_path : `/${att.file_path}`} target="_blank" rel="noreferrer" data-testid={`btn-download-att-${att.id}`}><Download className="h-4 w-4" /></a>
                        </Button>
                        {canEdit && (
                          <Button size="sm" variant="ghost" onClick={async () => {
                            await apiRequest("DELETE", `/api/proposal-attachments/${att.id}`);
                            refetchAttachments();
                          }} data-testid={`btn-delete-att-${att.id}`}><Trash2 className="h-4 w-4 text-red-500" /></Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </TabsContent>

            {/* ── AI Assist Tab ── */}
            <TabsContent value="ai" className="m-0 p-6 space-y-4">
              <div className="bg-gradient-to-br from-primary/5 to-blue-50 dark:to-blue-950/20 rounded-lg p-4">
                <div className="flex items-center gap-2 mb-3">
                  <Bot className="h-5 w-5 text-primary" />
                  <h3 className="font-medium text-sm">AI Proposal Assistant</h3>
                </div>
                <p className="text-xs text-muted-foreground mb-4">AI helps you draft professional, accurate proposals. It will never invent facts — it flags missing information instead.</p>
                {aiStatus && !aiStatus.available && (
                  <p className="text-xs text-amber-700 dark:text-amber-300 mb-3" data-testid="text-ai-unavailable">{aiStatus.message}</p>
                )}

                <Button
                  size="lg"
                  onClick={handleAiFillAll}
                  disabled={aiLoading || !proposalId || aiStatus?.available === false}
                  className="w-full mb-4 bg-primary hover:bg-primary/90 text-primary-foreground"
                  data-testid="btn-ai-fill-all"
                >
                  {aiLoading && aiAction === "fill_all"
                    ? <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                    : <Sparkles className="h-4 w-4 mr-2" />}
                  Help me write this proposal
                </Button>
                <p className="text-[11px] text-muted-foreground -mt-2 mb-3">Drafts scope, assumptions, exclusions, payment terms, and warranty in one shot. You can edit everything before sending.</p>

                <div className="grid grid-cols-2 gap-2">
                  {[
                    { action: "draft_scope", label: "Draft Scope from Notes", icon: FileText },
                    { action: "improve_scope", label: "Improve Scope Quality", icon: TrendingUp },
                    { action: "suggest_assumptions", label: "Suggest Assumptions", icon: CheckCheck },
                    { action: "suggest_exclusions", label: "Suggest Exclusions", icon: XCircle },
                    { action: "suggest_payment_terms", label: "Draft Payment Terms", icon: DollarSign },
                    { action: "suggest_warranty", label: "Draft Warranty Terms", icon: ShieldCheck },
                    { action: "generate_summary", label: "Generate Summary", icon: Sparkles },
                    { action: "flag_missing", label: "Flag Missing Info", icon: AlertTriangle },
                  ].map(({ action, label, icon: Icon }) => (
                    <Button key={action} size="sm" variant="outline" onClick={() => handleAi(action)}
                      disabled={aiLoading || !proposalId || aiStatus?.available === false} className="justify-start text-xs h-9" data-testid={`btn-ai-${action}`}>
                      {aiLoading && aiAction === action ? <Loader2 className="h-3 w-3 mr-2 animate-spin" /> : <Icon className="h-3 w-3 mr-2" />}
                      {label}
                    </Button>
                  ))}
                </div>
              </div>
              {aiResult && (
                <div className="border rounded-lg p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">AI Result</p>
                    <div className="flex gap-2">
                      <Button size="sm" variant="outline" onClick={applyAiResult} data-testid="btn-apply-ai">Apply to Proposal</Button>
                      <Button size="sm" variant="ghost" onClick={() => setAiResult("")}>Dismiss</Button>
                    </div>
                  </div>
                  <pre className="text-sm whitespace-pre-wrap font-sans text-foreground">{aiResult}</pre>
                </div>
              )}
              {!proposalId && (
                <div className="text-center py-4 text-muted-foreground text-sm">
                  <Bot className="h-8 w-8 mx-auto mb-2 opacity-30" />
                  Save the proposal first to use AI assistance.
                </div>
              )}
            </TabsContent>

            {/* ── History Tab ── */}
            <TabsContent value="history" className="m-0 p-6">
              {events.length === 0 ? (
                <p className="text-center text-muted-foreground text-sm py-8">No history yet.</p>
              ) : (() => {
                const lastSentIdx = events.map((e, i) => ({ e, i })).filter(({ e }) => e.eventType === "sent").at(-1)?.i ?? -1;
                const lastSentNotes = lastSentIdx >= 0 ? events[lastSentIdx].notes ?? "" : "";
                const showResend = isAdmin && lastSentIdx >= 0 && (lastSentNotes.includes("failed") || lastSentNotes.includes("skipped") || lastSentNotes.includes("No client email"));
                return (
                  <div className="space-y-3">
                    {events.map((ev, i) => (
                      <div key={ev.id} className="flex gap-3">
                        <div className="flex flex-col items-center">
                          <div className={cn("h-7 w-7 rounded-full flex items-center justify-center shrink-0",
                            ev.eventType === "client_message" ? "bg-violet-100" :
                            ev.eventType === "admin_reply" ? "bg-emerald-100" :
                            ev.eventType === "email_resent" ? "bg-blue-100" :
                            "bg-primary/10"
                          )}>
                            {ev.eventType === "client_message"
                              ? <MessageSquare className="h-3.5 w-3.5 text-violet-600" />
                              : ev.eventType === "admin_reply"
                              ? <Reply className="h-3.5 w-3.5 text-emerald-600" />
                              : ev.eventType === "email_resent"
                              ? <Mail className="h-3.5 w-3.5 text-blue-600" />
                              : <History className="h-3.5 w-3.5 text-primary" />}
                          </div>
                          {i < events.length - 1 && <div className="w-0.5 flex-1 bg-border mt-1" />}
                        </div>
                        <div className="pb-4 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-sm font-medium capitalize">
                              {normalizeEventType(ev.eventType)}
                            </p>
                            {isAdmin && ev.eventType === "client_message" && proposalId && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-6 text-xs px-2"
                                onClick={() => {
                                  if (replyingToEventId === ev.id) {
                                    setReplyingToEventId(null);
                                    setReplyText("");
                                  } else {
                                    setReplyingToEventId(ev.id);
                                    setReplyText("");
                                    setReplyNotifyClient(false);
                                  }
                                }}
                                data-testid={`btn-reply-event-${ev.id}`}
                              >
                                <Reply className="h-3 w-3 mr-1" />
                                Reply
                              </Button>
                            )}
                          </div>
                          <p className="text-xs text-muted-foreground">{fmtDate(ev.createdAt)} — {ev.actorName || "System"}{ev.actorEmail ? ` (${ev.actorEmail})` : ""}</p>
                          {ev.notes && ev.eventType === "client_message" && (
                            <p className="text-xs mt-1 px-2 py-1.5 rounded bg-violet-50 dark:bg-violet-950/30 border border-violet-200 dark:border-violet-800 text-violet-800 dark:text-violet-200 whitespace-pre-wrap">{ev.notes}</p>
                          )}
                          {ev.notes && ev.eventType === "admin_reply" && (
                            <p className="text-xs mt-1 px-2 py-1.5 rounded bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 whitespace-pre-wrap">{ev.notes}</p>
                          )}
                          {ev.notes && (ev.eventType === "sent" || ev.eventType === "email_resent") && (() => {
                            const parts = ev.notes.split(" | Portal: ");
                            const label = parts[0];
                            const link = parts[1];
                            const isFailed = label.includes("failed") || label.includes("No client email");
                            return (
                              <div className="text-xs mt-1 space-y-0.5">
                                <p className={isFailed ? "text-destructive" : "text-muted-foreground"}>{label}</p>
                                {link && (
                                  <p className="text-muted-foreground">
                                    View link:{" "}
                                    <a href={link} target="_blank" rel="noopener noreferrer" className="text-primary underline break-all" data-testid="link-sent-portal">
                                      {link}
                                    </a>
                                  </p>
                                )}
                                {showResend && i === lastSentIdx && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="mt-2 h-7 text-xs"
                                    disabled={resendEmailMutation.isPending}
                                    onClick={() => resendEmailMutation.mutate()}
                                    data-testid="btn-resend-email"
                                  >
                                    {resendEmailMutation.isPending ? <Loader2 className="h-3 w-3 mr-1.5 animate-spin" /> : <Mail className="h-3 w-3 mr-1.5" />}
                                    Resend Email
                                  </Button>
                                )}
                              </div>
                            );
                          })()}
                          {ev.notes && ev.eventType !== "sent" && ev.eventType !== "email_resent" && ev.eventType !== "client_message" && ev.eventType !== "admin_reply" && <p className="text-xs text-muted-foreground mt-0.5">{ev.notes}</p>}
                          {isAdmin && replyingToEventId === ev.id && (
                            <div className="mt-2 space-y-2 border border-border rounded-md p-3 bg-muted/30">
                              <Textarea
                                placeholder="Type your reply to the client..."
                                value={replyText}
                                onChange={e => setReplyText(e.target.value)}
                                className="text-xs min-h-[80px] resize-none"
                                data-testid="textarea-reply"
                              />
                              <div className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  id={`notify-client-${ev.id}`}
                                  checked={replyNotifyClient}
                                  onChange={e => setReplyNotifyClient(e.target.checked)}
                                  className="h-3.5 w-3.5"
                                  data-testid="checkbox-notify-client"
                                />
                                <label htmlFor={`notify-client-${ev.id}`} className="text-xs text-muted-foreground cursor-pointer select-none">
                                  Notify client by email
                                </label>
                              </div>
                              <div className="flex items-center gap-2">
                                <Button
                                  size="sm"
                                  className="h-7 text-xs"
                                  disabled={!replyText.trim() || replyMutation.isPending}
                                  onClick={() => replyMutation.mutate({ message: replyText, notifyClient: replyNotifyClient })}
                                  data-testid="btn-submit-reply"
                                >
                                  {replyMutation.isPending ? <Loader2 className="h-3 w-3 mr-1.5 animate-spin" /> : <Reply className="h-3 w-3 mr-1.5" />}
                                  Send Reply
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 text-xs"
                                  onClick={() => { setReplyingToEventId(null); setReplyText(""); }}
                                  data-testid="btn-cancel-reply"
                                >
                                  Cancel
                                </Button>
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </TabsContent>

            {/* ── Preview Tab ── */}
            <TabsContent value="preview" className="m-0">
              <div className="flex items-center justify-between gap-2 px-6 pt-4 pb-2 border-b">
                <div className="text-xs text-muted-foreground">
                  This is an HTML preview using your saved branding. Click <strong>Preview PDF</strong> to see the exact PDF clients will receive.
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!proposalId}
                  onClick={() => proposalId && window.open(`/api/contractor-proposals/${proposalId}/pdf`, "_blank")}
                  data-testid="btn-preview-pdf"
                >
                  <FileText className="h-3.5 w-3.5 mr-1.5" /> Preview PDF
                </Button>
              </div>
              <ProposalPreview proposal={current as Proposal} lineItems={lineItems} subtotal={subtotal} tax={tax} discount={discount} total={total} branding={contractorBranding} attachments={attachments} />
            </TabsContent>
          </ScrollArea>
        </Tabs>
      </ProposalErrorBoundary>
      </SheetContent>
    </Sheet>
    </>
  );
}

// ─── Line Item Row ────────────────────────────────────────────────────────────

function LineItemRow({ item, canEdit, onDelete, onRefresh }: { item: LineItem; canEdit: boolean; onDelete: () => void; onRefresh: () => void }) {
  const { toast } = useToast();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ name: item.name, description: item.description ?? "", quantity: item.quantity, unitPrice: item.unitPrice, category: item.category ?? "" });

  const saveMutation = useMutation({
    mutationFn: () => apiRequest("PATCH", `/api/proposal-line-items/${item.id}`, { ...form, unitPrice: form.unitPrice, quantity: form.quantity }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals"] }); onRefresh(); setEditing(false); },
    onError: (e: any) => toast({ title: e?.message || "Failed to save", variant: "destructive" }),
  });

  const lineTotal = (parseFloat(form.quantity || "1") || 1) * (parseFloat(form.unitPrice || "0") || 0);

  if (editing) {
    return (
      <div className="border rounded-lg p-3 space-y-2 bg-muted/30">
        <div className="grid grid-cols-4 gap-2">
          <Input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="Item name" className="col-span-2 h-8 text-sm" data-testid={`input-item-name-${item.id}`} />
          <Input value={form.category} onChange={e => setForm(f => ({ ...f, category: e.target.value }))} placeholder="Category" className="h-8 text-sm" />
          <div className="flex gap-1">
            <Button size="sm" className="h-8 flex-1" onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending} data-testid={`btn-save-item-${item.id}`}>Save</Button>
            <Button size="sm" variant="ghost" className="h-8" onClick={() => setEditing(false)}>✕</Button>
          </div>
        </div>
        <Input value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} placeholder="Description" className="h-8 text-sm" />
        <div className="grid grid-cols-3 gap-2">
          <div className="flex items-center gap-1">
            <Label className="text-xs w-6 shrink-0">Qty</Label>
            <Input type="number" value={form.quantity ?? ""} onChange={e => setForm(f => ({ ...f, quantity: e.target.value }))} className="h-8 text-sm" />
          </div>
          <div className="flex items-center gap-1">
            <Label className="text-xs w-14 shrink-0">Unit $</Label>
            <Input type="number" value={form.unitPrice ?? ""} onChange={e => setForm(f => ({ ...f, unitPrice: e.target.value }))} className="h-8 text-sm" />
          </div>
          <div className="flex items-center justify-end text-sm font-medium">Total: {fmt(lineTotal)}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-between p-3 border rounded-lg hover:bg-muted/30 group">
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <p className="text-sm font-medium truncate">{item.name}</p>
          {item.aiGenerated && <span className="text-xs text-primary bg-primary/10 rounded px-1">AI</span>}
          {item.optional && <span className="text-xs text-muted-foreground bg-muted rounded px-1">Optional</span>}
          {item.category && <span className="text-xs text-muted-foreground">{item.category}</span>}
        </div>
        {item.description && <p className="text-xs text-muted-foreground truncate mt-0.5">{item.description}</p>}
        <p className="text-xs text-muted-foreground">{item.quantity} × {fmt(item.unitPrice)}</p>
      </div>
      <div className="flex items-center gap-3 ml-4 shrink-0">
        <span className="text-sm font-semibold">{fmt(item.lineTotal)}</span>
        {canEdit && (
          <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
            <Button size="sm" variant="ghost" className="h-7 w-7 p-0" onClick={() => setEditing(true)} data-testid={`btn-edit-item-${item.id}`}><Edit className="h-3.5 w-3.5" /></Button>
            <Button size="sm" variant="ghost" className="h-7 w-7 p-0" onClick={onDelete} data-testid={`btn-delete-item-${item.id}`}><Trash2 className="h-3.5 w-3.5 text-red-500" /></Button>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Proposal Preview ─────────────────────────────────────────────────────────

function ProposalPreview({ proposal, lineItems, subtotal, tax, discount, total, branding, attachments, getDownloadUrl }: {
  proposal: Proposal; lineItems: LineItem[]; subtotal: number; tax: number; discount: number; total: number; branding?: any; attachments?: any[];
  getDownloadUrl?: (att: any) => string;
}) {
  const accentColor = branding?.primary_color || "#0f766e";
  const businessName = branding?.business_name;
  const tagline = branding?.tagline;
  const websiteUrl = branding?.website_url;
  const licenseNumber = branding?.license_number;
  const coverNote = branding?.cover_note;
  const footerText = branding?.footer_text;
  const signatureText = branding?.signature_text;

  return (
    <div className="bg-white dark:bg-gray-950 min-h-full">
      {/* Branded Header Bar */}
      <div className="h-2" style={{ backgroundColor: accentColor }} />
      <div className="px-8 py-6 border-b" style={{ borderColor: accentColor + "30" }}>
        <div className="max-w-3xl mx-auto flex justify-between items-start">
          <div>
            {businessName ? (
              <div className="flex items-center gap-3 mb-1">
                <div className="w-10 h-10 rounded-lg flex items-center justify-center text-white font-bold text-lg" style={{ backgroundColor: accentColor }}>
                  {businessName.charAt(0).toUpperCase()}
                </div>
                <div>
                  <h2 className="font-bold text-lg text-gray-900 dark:text-white leading-tight">{businessName}</h2>
                  {tagline && <p className="text-xs text-muted-foreground">{tagline}</p>}
                </div>
              </div>
            ) : null}
            <h1 className="text-2xl font-bold text-gray-900 dark:text-white mt-2">{proposal.title || "Proposal"}</h1>
            <p className="text-sm text-muted-foreground mt-1">{proposal.proposalNumber}</p>
          </div>
          <div className="text-right text-sm text-muted-foreground space-y-0.5">
            <p>Date: {fmtDate(proposal.issueDate)}</p>
            {proposal.expirationDate && <p>Expires: {fmtDate(proposal.expirationDate)}</p>}
            {proposal.estimatorName && <p>Prepared by: {proposal.estimatorName}</p>}
            {websiteUrl && <p className="text-xs">{websiteUrl}</p>}
            {licenseNumber && <p className="text-xs">Lic. #{licenseNumber}</p>}
          </div>
        </div>
      </div>

      <div className="p-8 max-w-3xl mx-auto space-y-8">
        {(coverNote || proposal.clientMessage) && (
          <div className="rounded-lg p-4 italic text-sm text-muted-foreground border-l-4" style={{ borderColor: accentColor, backgroundColor: accentColor + "10" }}>
            "{coverNote || proposal.clientMessage}"
          </div>
        )}
        {proposal.scopeOfWork && (
          <div>
            <h2 className="text-base font-semibold mb-2 pb-1 border-b">Scope of Work</h2>
            <p className="text-sm whitespace-pre-wrap text-gray-700 dark:text-gray-300">{proposal.scopeOfWork}</p>
          </div>
        )}
        {lineItems.length > 0 && (
          <div>
            <h2 className="text-base font-semibold mb-3 pb-1 border-b">Pricing</h2>
            <table className="w-full text-sm">
              <thead><tr className="text-muted-foreground border-b">
                <th className="text-left py-1 font-medium">Item</th>
                <th className="text-right py-1 font-medium">Qty</th>
                <th className="text-right py-1 font-medium">Unit Price</th>
                <th className="text-right py-1 font-medium">Total</th>
              </tr></thead>
              <tbody className="divide-y divide-border">
                {lineItems.filter(i => i.selected).map(item => (
                  <tr key={item.id}>
                    <td className="py-1.5">
                      <p>{item.name}{item.optional ? " (Optional)" : ""}</p>
                      {item.description && <p className="text-xs text-muted-foreground">{item.description}</p>}
                    </td>
                    <td className="text-right py-1.5">{item.quantity}</td>
                    <td className="text-right py-1.5">{fmt(item.unitPrice)}</td>
                    <td className="text-right py-1.5 font-medium">{fmt(item.lineTotal)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-3 border-t pt-3 space-y-1 text-sm max-w-xs ml-auto">
              <div className="flex justify-between"><span className="text-muted-foreground">Subtotal</span><span>{fmt(subtotal)}</span></div>
              {tax > 0 && <div className="flex justify-between"><span className="text-muted-foreground">Tax</span><span>{fmt(tax)}</span></div>}
              {discount > 0 && <div className="flex justify-between"><span className="text-muted-foreground">Discount</span><span>-{fmt(discount)}</span></div>}
              <div className="flex justify-between font-semibold border-t pt-1"><span>Total</span><span>{fmt(total)}</span></div>
            </div>
          </div>
        )}
        {proposal.assumptions && (
          <div>
            <h2 className="text-base font-semibold mb-2 pb-1 border-b">Assumptions</h2>
            <p className="text-sm whitespace-pre-wrap text-gray-700 dark:text-gray-300">{proposal.assumptions}</p>
          </div>
        )}
        {proposal.exclusions && (
          <div>
            <h2 className="text-base font-semibold mb-2 pb-1 border-b">Exclusions</h2>
            <p className="text-sm whitespace-pre-wrap text-gray-700 dark:text-gray-300">{proposal.exclusions}</p>
          </div>
        )}
        {proposal.paymentTerms && (
          <div>
            <h2 className="text-base font-semibold mb-2 pb-1 border-b">Payment Terms</h2>
            <p className="text-sm whitespace-pre-wrap text-gray-700 dark:text-gray-300">{proposal.paymentTerms}</p>
          </div>
        )}
        {proposal.warrantyNotes && (
          <div>
            <h2 className="text-base font-semibold mb-2 pb-1 border-b">Warranty</h2>
            <p className="text-sm whitespace-pre-wrap text-gray-700 dark:text-gray-300">{proposal.warrantyNotes}</p>
          </div>
        )}
        {attachments && attachments.length > 0 && (
          <div>
            <h2 className="text-base font-semibold mb-3 pb-1 border-b">Attachments</h2>
            <div className="space-y-3">
              {attachments.map((att: any) => {
                const isImage = /\.(png|jpg|jpeg|gif|webp|svg)$/i.test(att.file_name || "");
                const downloadHref = getDownloadUrl
                  ? getDownloadUrl(att)
                  : (att.file_path?.startsWith("/") ? att.file_path : `/${att.file_path}`);
                return (
                  <div key={att.id}>
                    {isImage ? (
                      <div className="space-y-1.5">
                        <p className="text-xs font-medium text-muted-foreground">{att.file_name}{att.attachment_type ? ` — ${att.attachment_type.replace(/_/g, " ")}` : ""}</p>
                        <img
                          src={downloadHref}
                          alt={att.file_name}
                          className="max-w-full max-h-64 rounded border object-contain"
                          data-testid={`attachment-img-${att.id}`}
                        />
                      </div>
                    ) : (
                      <a
                        href={downloadHref}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-2 p-2.5 rounded border hover:bg-muted/50 transition-colors group"
                        data-testid={`attachment-link-${att.id}`}
                      >
                        <Paperclip className="h-4 w-4 text-muted-foreground shrink-0" />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium truncate group-hover:text-primary transition-colors">{att.file_name}</p>
                          {att.attachment_type && <p className="text-xs text-muted-foreground capitalize">{att.attachment_type.replace(/_/g, " ")}</p>}
                        </div>
                        <Download className="h-4 w-4 text-muted-foreground shrink-0" />
                      </a>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {proposal.status === "approved" && proposal.approvalName && (
          <div className="border-2 border-green-500 rounded-lg p-4 bg-green-50 dark:bg-green-950/20">
            <div className="flex items-center gap-2 mb-2">
              <CheckCircle className="h-5 w-5 text-green-600" />
              <h2 className="font-semibold text-green-700">Approved</h2>
            </div>
            <p className="text-sm text-green-700">Approved by <strong>{proposal.approvalName}</strong> ({proposal.approvalEmail})</p>
            <p className="text-xs text-green-600 mt-1">{fmtDate(proposal.approvalAt)}</p>
          </div>
        )}
        {signatureText && (
          <div className="mt-8 pt-4 border-t">
            <p className="text-sm font-medium text-gray-700 dark:text-gray-300">{signatureText}</p>
            {businessName && <p className="text-xs text-muted-foreground mt-0.5">{businessName}</p>}
          </div>
        )}
      </div>

      {/* Branded Footer */}
      {(footerText || businessName) && (
        <div className="px-8 py-4 border-t text-center" style={{ borderColor: accentColor + "30", backgroundColor: accentColor + "08" }}>
          <p className="text-xs text-muted-foreground">{footerText || businessName}</p>
        </div>
      )}
      <div className="h-2" style={{ backgroundColor: accentColor }} />
    </div>
  );
}

// ─── Invoice Detail Panel ─────────────────────────────────────────────────────

function InvoiceDetailPanel({
  invoice, onClose, isAdmin, proposalStatus
}: { invoice: Invoice; onClose: () => void; isAdmin: boolean; proposalStatus?: string }) {
  const { toast } = useToast();
  const [tab, setTab] = useState("summary");
  const [payAmount, setPayAmount] = useState("");
  const [payMethod, setPayMethod] = useState("check");
  const [payRef, setPayRef] = useState("");
  const [payDescription, setPayDescription] = useState("");
  const [payTradeCompId, setPayTradeCompId] = useState("");
  const [payIdemKey, setPayIdemKey] = useState(() => crypto.randomUUID());
  const [cuttingCheck, setCuttingCheck] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [attUploading, setAttUploading] = useState(false);
  const DESCRIPTION_REQUIRED = new Set(["trade_credit", "rent_credit", "other"]);

  const { data: payments = [], refetch: refetchPayments } = useQuery<Payment[]>({
    queryKey: ["/api/contractor-invoices", invoice.id, "payments"],
    queryFn: async () => {
      const r = await fetch(`/api/contractor-invoices/${invoice.id}/payments`, { credentials: "include" });
      if (!r.ok) return [];
      const rows = await r.json();
      // The endpoint returns raw rows (snake_case) — normalize the fields the UI reads.
      return (Array.isArray(rows) ? rows : []).map((p: any) => ({
        ...p,
        amount: p.amount,
        paymentMethod: p.paymentMethod ?? p.payment_method,
        referenceNumber: p.referenceNumber ?? p.reference_number,
        notes: p.notes,
        paidAt: p.paidAt ?? p.paid_at,
        status: p.status,
      }));
    },
  });

  const { data: reminders = [] } = useQuery<any[]>({
    queryKey: ["/api/contractor-invoices", invoice.id, "reminder-logs"],
    queryFn: async () => {
      const r = await fetch(`/api/contractor-invoices/${invoice.id}/reminder-logs`, { credentials: "include" });
      return r.ok ? r.json() : [];
    },
    enabled: isAdmin,
  });

  const { data: auditActions = [] } = useQuery<any[]>({
    queryKey: ["/api/contractor-invoices", invoice.id, "audit"],
    queryFn: async () => {
      const r = await fetch(`/api/contractor-invoices/${invoice.id}/audit`, { credentials: "include" });
      return r.ok ? r.json() : [];
    },
    enabled: isAdmin,
  });

  const { data: invoiceAttachments = [], refetch: refetchInvoiceAttachments } = useQuery<any[]>({
    queryKey: ["/api/contractor-invoices", invoice.id, "attachments"],
    queryFn: async () => {
      const r = await fetch(`/api/contractor-invoices/${invoice.id}/attachments`, { credentials: "include" });
      return r.ok ? r.json() : [];
    },
  });

  const { data: termSettings = {} } = useQuery<any>({
    queryKey: ["/api/invoice-term-settings"],
    queryFn: async () => {
      const r = await fetch("/api/invoice-term-settings", { credentials: "include" });
      return r.ok ? r.json() : {};
    },
    enabled: isAdmin,
  });

  const proposalBlocked = invoice.proposalId && proposalStatus && proposalStatus !== "approved";
  const balance = parseFloat(invoice.balanceDue ?? invoice.amount ?? "0");
  const canEditAttachments = !isAdmin && ["draft", "submitted"].includes(invoice.status) || isAdmin;

  async function handleInvoiceAttachmentUpload(e: React.ChangeEvent<HTMLInputElement>) {
    if (!e.target.files?.[0]) return;
    const fd = new FormData();
    fd.append("file", e.target.files[0]);
    fd.append("attachmentType", "supporting_doc");
    setAttUploading(true);
    try {
      const r = await fetch(`/api/contractor-invoices/${invoice.id}/attachments`, {
        method: "POST", credentials: "include", body: fd,
      });
      if (!r.ok) throw new Error("Upload failed");
      refetchInvoiceAttachments();
      toast({ title: "File attached" });
    } catch { toast({ title: "Upload failed", variant: "destructive" }); }
    finally { setAttUploading(false); e.target.value = ""; }
  }

  // Approved fair-market-value trade / barter valuations available to apply as a
  // trade_credit payment on this invoice. The valuation's contractor must be the
  // invoice's payee (contractor_trade_compensation.contractor_user_id ===
  // contractor_invoices.contractor_id) — the same link the server enforces in
  // checkTradeCreditApplicable — and it must not already be bound to a contractor
  // or expense payment.
  const { data: tradeComps = [], refetch: refetchTradeComps } = useQuery<any[]>({
    queryKey: ["/api/contractor-trade-compensation", invoice.companyId, invoice.contractorId, "payable"],
    queryFn: async () => {
      const r = await fetch(`/api/contractor-trade-compensation?companyId=${invoice.companyId || ""}`, { credentials: "include" });
      if (!r.ok) return [];
      const rows = await r.json();
      return (Array.isArray(rows) ? rows : []).filter((t: any) =>
        t.approvedAt && !t.contractorPaymentId && !t.expensePaymentId &&
        String(t.valuationMethod || "").toLowerCase() === "fair_market_value" &&
        !!invoice.contractorId && t.contractorUserId === invoice.contractorId);
    },
    enabled: isAdmin && payMethod === "trade_credit",
  });

  // Inline "record + approve a valuation" for this contractor, so a trade/barter
  // payment never dead-ends on an empty dropdown. Scoped to this invoice's
  // company + contractor; uses the existing create + approve routes (admin/manager
  // only). /app/trade-compensation writes an unrelated table and is not an
  // eligible source here.
  const [showNewValuation, setShowNewValuation] = useState(false);
  const [newVal, setNewVal] = useState({ itemName: "", amount: "", notes: "" });
  const [creatingVal, setCreatingVal] = useState(false);
  const newValValid = newVal.itemName.trim().length > 0 && parseFloat(newVal.amount) > 0;

  async function handleCreateValuation() {
    if (!newValValid || !invoice.companyId || !invoice.contractorId) return;
    setCreatingVal(true);
    try {
      const idempotencyKey = crypto.randomUUID();
      const res = await apiRequest("POST", "/api/contractor-trade-compensation", {
        companyId: invoice.companyId,
        contractorUserId: invoice.contractorId,
        itemName: newVal.itemName.trim(),
        description: newVal.notes.trim() || undefined,
        quantity: "1",
        unitValue: parseFloat(newVal.amount).toFixed(2),
        valuationMethod: "fair_market_value",
        idempotencyKey,
      });
      const created = await res.json();
      await apiRequest("POST", `/api/contractor-trade-compensation/${created.id}/approve`, {});
      await queryClient.invalidateQueries({ queryKey: ["/api/contractor-trade-compensation"] });
      await refetchTradeComps();
      setPayTradeCompId(created.id);
      setShowNewValuation(false);
      setNewVal({ itemName: "", amount: "", notes: "" });
      toast({ title: "Valuation recorded and approved" });
    } catch (e: any) {
      toast({ title: String(e?.message || "Could not create valuation").replace(/^\d+:\s*/, ""), variant: "destructive" });
    } finally {
      setCreatingVal(false);
    }
  }

  const payMutation = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = {
        amount: parseFloat(payAmount), paymentMethod: payMethod, referenceNumber: payRef,
        idempotencyKey: payIdemKey,
      };
      if (DESCRIPTION_REQUIRED.has(payMethod)) body.description = payDescription.trim();
      if (payMethod === "trade_credit") body.tradeCompensationId = payTradeCompId;
      const res = await fetch(`/api/contractor-invoices/${invoice.id}/payments`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json", "Idempotency-Key": payIdemKey },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).message || `Payment failed (${res.status})`);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-invoices"] });
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-trade-compensation"] });
      refetchPayments();
      setPayAmount(""); setPayRef(""); setPayDescription(""); setPayTradeCompId("");
      setPayIdemKey(crypto.randomUUID());
      toast({ title: "Payment recorded" });
    },
    onError: (e: any) => toast({ title: e?.message || "Payment failed", variant: "destructive" }),
  });

  async function handleCutCheck() {
    setCuttingCheck(true);
    const idem = crypto.randomUUID();
    try {
      const res = await fetch(`/api/contractor-invoices/${invoice.id}/cut-check`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json", "Idempotency-Key": idem },
        body: JSON.stringify({ idempotencyKey: idem, amount: payAmount ? parseFloat(payAmount) : undefined }),
      });
      if (!res.ok) {
        const msg = (await res.json().catch(() => ({}))).message || `Cut Check failed (${res.status})`;
        throw new Error(msg);
      }
      const blob = await res.blob();
      window.open(URL.createObjectURL(blob), "_blank");
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-invoices"] });
      refetchPayments();
      setPayAmount("");
      toast({ title: "Check issued" });
    } catch (e: any) {
      toast({ title: e?.message || "Cut Check failed", variant: "destructive" });
    } finally { setCuttingCheck(false); }
  }

  const reminderMutation = useMutation({
    mutationFn: () => apiRequest("POST", `/api/contractor-invoices/${invoice.id}/send-reminder`, {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-invoices"] });
      toast({ title: "Reminder sent" });
    },
  });

  return (
    <Sheet open onOpenChange={() => onClose()}>
      <SheetContent side="right" className="!w-screen !max-w-none sm:!max-w-2xl p-0 flex flex-col">
        <SheetHeader className="px-4 sm:px-6 py-4 border-b shrink-0">
          <div className="flex items-start justify-between">
            <div>
              <SheetTitle className="text-base">Invoice #{invoice.invoiceNumber || invoice.id.slice(0, 8)}</SheetTitle>
              {invoice.title && <p className="text-sm text-muted-foreground mt-0.5">{invoice.title}</p>}
              <div className="flex items-center gap-2 mt-1">
                <InvoiceBadge status={invoice.status} />
                {proposalBlocked && (
                  <span className="inline-flex items-center gap-1 text-xs text-orange-600 bg-orange-50 dark:bg-orange-950/20 rounded px-1.5 py-0.5">
                    <Lock className="h-3 w-3" /> Proposal not approved
                  </span>
                )}
              </div>
            </div>
            <div className="text-right">
              <p className="text-lg font-bold text-primary">{fmt(invoice.amount)}</p>
              {balance > 0 && balance < parseFloat(invoice.amount || "0") && (
                <p className="text-xs text-orange-600">Balance: {fmt(balance)}</p>
              )}
              {balance <= 0 && <p className="text-xs text-green-600">Paid in full</p>}
            </div>
          </div>
        </SheetHeader>

        <Tabs value={tab} onValueChange={setTab} className="flex flex-col flex-1 min-h-0">
          <TabsList className="shrink-0 w-full rounded-none border-b bg-transparent h-auto p-0 justify-start gap-0 overflow-x-auto">
            {[
              { value: "summary", label: "Summary" },
              { value: "payments", label: "Payments" },
              { value: "attachments", label: `Attachments${invoiceAttachments.length > 0 ? ` (${invoiceAttachments.length})` : ""}` },
              { value: "terms", label: "Terms" },
              { value: "linked", label: "Linked Proposal" },
              ...(isAdmin ? [{ value: "reminders", label: "Reminders" }, { value: "audit", label: "Audit Trail" }] : []),
            ].map(t => (
              <TabsTrigger key={t.value} value={t.value}
                className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent px-4 py-2.5 text-sm whitespace-nowrap"
                data-testid={`tab-invoice-${t.value}`}>
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>

          <ScrollArea className="flex-1">
            <TabsContent value="summary" className="m-0 p-6 space-y-4">
              {isAdmin && (invoice.status === "draft" || invoice.status === "submitted") && (
                <div className="rounded-lg border p-4 space-y-2" data-testid="panel-invoice-admin-status">
                  <p className="text-sm font-medium">{invoice.status === "draft" ? "Draft: finalize it for the contractor" : "Submitted: review and approve"}</p>
                  <InvoiceAdminActions invoice={invoice} onDone={onClose} />
                </div>
              )}
              {isAdmin && invoice.status === "approved" && (
                <p className="text-xs text-muted-foreground" data-testid="text-invoice-approved-next">Approved. Record payment or cut a check from the Payments tab.</p>
              )}
              {!isAdmin && invoice.status === "draft" && !proposalBlocked && (
                <div className="rounded-lg border border-primary/30 bg-primary/5 p-4">
                  <p className="text-sm font-medium mb-1">Ready to submit?</p>
                  <p className="text-xs text-muted-foreground mb-3">Once submitted, the company will review and approve or request changes.</p>
                  <Button className="w-full" onClick={async () => {
                    setSubmitting(true);
                    try {
                      await apiRequest("POST", `/api/contractor-invoices/${invoice.id}/submit`, {});
                      queryClient.invalidateQueries({ queryKey: ["/api/contractor-invoices"] });
                      toast({ title: "Invoice submitted for approval" });
                      onClose();
                    } catch {
                      toast({ title: "Failed to submit invoice", variant: "destructive" });
                    } finally { setSubmitting(false); }
                  }} disabled={submitting} data-testid="btn-panel-submit-invoice">
                    {submitting ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Send className="h-4 w-4 mr-2" />}
                    Submit Invoice for Approval
                  </Button>
                </div>
              )}
              {!isAdmin && invoice.status === "draft" && !!proposalBlocked && (
                <div className="rounded-lg border border-orange-200 bg-orange-50 dark:bg-orange-950/20 p-4 text-sm">
                  <p className="font-medium text-orange-700">Submission blocked</p>
                  <p className="text-xs text-muted-foreground mt-1">This invoice is linked to a proposal that has not been approved yet. Once the proposal is approved, you can submit this invoice.</p>
                </div>
              )}
              <div className="grid grid-cols-2 gap-4 text-sm">
                <div><p className="text-muted-foreground text-xs">Invoice Date</p><p className="font-medium">{fmtDate(invoice.invoiceDate)}</p></div>
                <div><p className="text-muted-foreground text-xs">Due Date</p><p className="font-medium">{fmtDate(invoice.dueDate)}</p></div>
                <div><p className="text-muted-foreground text-xs">Amount</p><p className="font-bold text-lg text-primary">{fmt(invoice.amount)}</p></div>
                <div><p className="text-muted-foreground text-xs">Balance Due</p><p className="font-semibold">{fmt(invoice.balanceDue ?? invoice.amount)}</p></div>
              </div>

              {/* Traceability chain — clickable links to source documents */}
              {(invoice.proposalId || (invoice as any).contractId || (invoice as any).archivedToDocumentsAt) && (
                <div className="flex flex-wrap gap-2">
                  {invoice.proposalId && (
                    <a href={`/app/contractor-hub?section=proposals&id=${invoice.proposalId}`}
                      className="inline-flex items-center gap-1.5 text-xs bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 rounded-full px-3 py-1 hover:bg-blue-100 dark:hover:bg-blue-900/40 transition-colors" data-testid="link-invoice-source-proposal">
                      <FileText className="h-3 w-3" /> Source Proposal
                    </a>
                  )}
                  {invoice.proposalId && (
                    <a href={`/api/contractor-proposals/${invoice.proposalId}/pdf`} target="_blank" rel="noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 rounded-full px-3 py-1 hover:bg-blue-100 dark:hover:bg-blue-900/40 transition-colors" data-testid="link-invoice-proposal-pdf">
                      <Download className="h-3 w-3" /> Proposal PDF
                    </a>
                  )}
                  {(invoice as any).contractId && (
                    <a href={`/app/contractor-hub?section=contracts&id=${(invoice as any).contractId}`}
                      className="inline-flex items-center gap-1.5 text-xs bg-purple-50 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800 text-purple-700 dark:text-purple-300 rounded-full px-3 py-1 hover:bg-purple-100 dark:hover:bg-purple-900/40 transition-colors" data-testid="link-invoice-source-contract">
                      <Briefcase className="h-3 w-3" /> Source Contract
                    </a>
                  )}
                  {(invoice as any).contractId && (
                    <a href={`/api/contractor-contracts/${(invoice as any).contractId}/download`} target="_blank" rel="noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs bg-purple-50 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800 text-purple-700 dark:text-purple-300 rounded-full px-3 py-1 hover:bg-purple-100 dark:hover:bg-purple-900/40 transition-colors" data-testid="link-invoice-contract-pdf">
                      <Download className="h-3 w-3" /> Contract PDF
                    </a>
                  )}
                  {(invoice as any).archivedToDocumentsAt && (
                    <span className="inline-flex items-center gap-1.5 text-xs bg-green-50 dark:bg-green-950/30 border border-green-200 dark:border-green-800 text-green-700 dark:text-green-300 rounded-full px-3 py-1" data-testid="chip-invoice-archived">
                      <Archive className="h-3 w-3" /> Archived to Documents
                    </span>
                  )}
                  {(invoice as any).archivedDocumentId && (
                    <a href={`/api/contractor-invoices/${invoice.id}/pdf`} target="_blank" rel="noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs bg-slate-50 dark:bg-slate-900/30 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 rounded-full px-3 py-1 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors" data-testid="link-view-pdf-invoice">
                      <Download className="h-3 w-3" /> Invoice PDF
                    </a>
                  )}
                </div>
              )}

              {invoice.description && (
                <div>
                  <p className="text-xs text-muted-foreground mb-1">Description</p>
                  <p className="text-sm">{invoice.description}</p>
                </div>
              )}
              {invoice.paymentTerms && (
                <div>
                  <p className="text-xs text-muted-foreground mb-1">Payment Terms</p>
                  <p className="text-sm">{invoice.paymentTerms}</p>
                </div>
              )}
            </TabsContent>

            <TabsContent value="terms" className="m-0 p-6 space-y-4">
              {(invoice.paymentMethodType && invoice.paymentMethodType !== "cash") && (
                <div className="rounded-lg border p-4 space-y-2">
                  <p className="text-sm font-medium">Payment Method for This Invoice</p>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded text-xs font-medium bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-200" data-testid="badge-payment-method">
                      {({"cash":"Cash","ach":"ACH/Bank Transfer","credit_card":"Credit Card","paypal":"PayPal","venmo":"Venmo","cash_app":"Cash App","apple_pay":"Apple Pay","trade":"Trade (Goods/Services)","barter":"Barter","rent_credit":"Rent Credit","mixed":"Mixed"} as Record<string,string>)[invoice.paymentMethodType] || invoice.paymentMethodType}
                    </span>
                    {invoice.writtenApprovalAttached && (
                      <span className="text-xs text-green-600 flex items-center gap-1" data-testid="badge-written-approval"><FileCheck className="h-3 w-3" /> Written approval attached</span>
                    )}
                  </div>
                  {invoice.nonCashPaymentDescription && (
                    <div><p className="text-xs text-muted-foreground">Description</p><p className="text-sm">{invoice.nonCashPaymentDescription}</p></div>
                  )}
                  {invoice.agreedTradeValue && parseFloat(invoice.agreedTradeValue) > 0 && (
                    <div><p className="text-xs text-muted-foreground">Agreed Trade Value</p><p className="text-sm font-medium">{fmt(invoice.agreedTradeValue)}</p></div>
                  )}
                  {invoice.rentCreditAmount && parseFloat(invoice.rentCreditAmount) > 0 && (
                    <div><p className="text-xs text-muted-foreground">Rent Credit Amount</p><p className="text-sm font-medium">{fmt(invoice.rentCreditAmount)}</p></div>
                  )}
                </div>
              )}

              {(parseFloat(invoice.disputedAmount || "0") > 0 || parseFloat(invoice.withheldAmount || "0") > 0 || parseFloat(invoice.setoffAmount || "0") > 0) && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 dark:bg-amber-950/20 p-4 space-y-2">
                  <p className="text-sm font-medium text-amber-800 dark:text-amber-200">Dispute / Setoff Details</p>
                  <div className="grid grid-cols-2 gap-3 text-sm">
                    {parseFloat(invoice.disputedAmount || "0") > 0 && (
                      <div><p className="text-xs text-muted-foreground">Disputed Amount</p><p className="font-medium text-amber-700">{fmt(invoice.disputedAmount)}</p></div>
                    )}
                    {parseFloat(invoice.withheldAmount || "0") > 0 && (
                      <div><p className="text-xs text-muted-foreground">Withheld Amount</p><p className="font-medium text-orange-700">{fmt(invoice.withheldAmount)}</p></div>
                    )}
                    {parseFloat(invoice.setoffAmount || "0") > 0 && (
                      <div><p className="text-xs text-muted-foreground">Setoff Amount</p><p className="font-medium text-red-700">{fmt(invoice.setoffAmount)}</p></div>
                    )}
                    {invoice.approvedAmount && parseFloat(invoice.approvedAmount) > 0 && (
                      <div><p className="text-xs text-muted-foreground">Approved Amount</p><p className="font-medium text-green-700">{fmt(invoice.approvedAmount)}</p></div>
                    )}
                  </div>
                  {invoice.setoffReason && (
                    <div><p className="text-xs text-muted-foreground mt-1">Setoff Reason</p><p className="text-sm">{invoice.setoffReason}</p></div>
                  )}
                </div>
              )}

              <div>
                <p className="text-sm font-medium mb-2">Invoice Terms & Conditions</p>
                <div className="rounded-lg border bg-muted/20 p-4 space-y-2.5 text-xs max-h-80 overflow-y-auto" data-testid="div-invoice-terms-list">
                  {buildInvoiceTermsList(termSettings).map((term, i) => (
                    <p key={i}><span className="font-semibold text-foreground">{i + 1}. {term.title}:</span> {term.text}</p>
                  ))}
                </div>
              </div>

              <p className="text-xs text-muted-foreground italic" data-testid="text-terms-disclaimer">These invoice terms are billing terms only and do not replace a written contract or legal advice.</p>
            </TabsContent>

            <TabsContent value="payments" className="m-0 p-6 space-y-4">
              {!isAdmin && !["paid", "void", "voided", "voided_duplicate", "rejected_duplicate"].includes(invoice.status) && balance > 0 && !proposalBlocked && (
                <Card className="border-primary/30">
                  <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><CreditCard className="h-4 w-4 text-primary" /> Pay Online</CardTitle></CardHeader>
                  <CardContent className="space-y-3">
                    <p className="text-xs text-muted-foreground">Pay this invoice securely online with a credit or debit card.</p>
                    <div className="flex items-center justify-between py-1">
                      <span className="text-sm">Balance Due</span>
                      <span className="text-lg font-bold text-primary">{fmt(balance)}</span>
                    </div>
                    <Button className="w-full" data-testid="btn-stripe-pay-invoice"
                      onClick={async () => {
                        try {
                          const resp = await apiRequest("POST", `/api/contractor-invoices/${invoice.id}/stripe-checkout-session`, {});
                          const data = await resp.json();
                          if (data.checkoutUrl) window.location.href = data.checkoutUrl;
                          else toast({ title: "Payment setup failed", description: data.message || "No checkout URL returned", variant: "destructive" });
                        } catch (e: any) {
                          toast({ title: "Payment setup failed", description: e?.message || "Could not create payment session", variant: "destructive" });
                        }
                      }}
                    >
                      <CreditCard className="h-4 w-4 mr-2" /> Pay {fmt(balance)} with Card
                    </Button>
                    <p className="text-xs text-muted-foreground text-center">Secured by Stripe. You will be redirected to complete payment.</p>
                  </CardContent>
                </Card>
              )}
              {isAdmin && !["paid", "voided", "voided_duplicate", "rejected_duplicate", "rejected"].includes(invoice.status) && !proposalBlocked && balance > 0 && (
                <Card>
                  <CardHeader className="pb-2"><CardTitle className="text-sm">Submit / Record Payment</CardTitle></CardHeader>
                  <CardContent className="space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label className="text-xs">Amount</Label>
                        <Input type="number" value={payAmount} onChange={e => setPayAmount(e.target.value)}
                          placeholder={`Max: $${balance.toFixed(2)}`} data-testid="input-payment-amount" />
                      </div>
                      <div>
                        <Label className="text-xs">Method</Label>
                        <Select value={payMethod} onValueChange={v => { setPayMethod(v); setPayTradeCompId(""); }}>
                          <SelectTrigger data-testid="select-payment-method"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="check">Check</SelectItem>
                            <SelectItem value="cash">Cash</SelectItem>
                            <SelectItem value="ach">ACH / Bank Transfer</SelectItem>
                            <SelectItem value="trade_credit">Trade / Barter</SelectItem>
                            <SelectItem value="rent_credit">Rent Credit</SelectItem>
                            <SelectItem value="other">Other / Manual</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                    {payMethod === "trade_credit" && (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <Label className="text-xs">Approved trade / barter valuation (fair market value)</Label>
                          <Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-xs"
                            onClick={() => setShowNewValuation(v => !v)} data-testid="btn-toggle-new-valuation">
                            {showNewValuation ? "Cancel" : "+ New valuation"}
                          </Button>
                        </div>
                        {!showNewValuation && (
                          <>
                            <Select value={payTradeCompId} onValueChange={setPayTradeCompId}>
                              <SelectTrigger data-testid="select-trade-compensation">
                                <SelectValue placeholder={tradeComps.length ? "Select a valuation…" : "No approved valuation yet"} />
                              </SelectTrigger>
                              <SelectContent>
                                {tradeComps.map((t: any) => (
                                  <SelectItem key={t.id} value={t.id}>{(t.itemName || "Trade item")} — {fmt(t.totalValue)}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            {!tradeComps.length && (
                              <p className="text-xs text-muted-foreground">
                                No approved fair-market-value valuation for this contractor yet. Use <span className="font-medium">+ New valuation</span> to record and approve one for this payment.
                              </p>
                            )}
                          </>
                        )}
                        {showNewValuation && (
                          <div className="space-y-2 rounded-md border p-3" data-testid="panel-new-valuation">
                            <div className="grid grid-cols-2 gap-2">
                              <div>
                                <Label className="text-xs">Item / goods or services</Label>
                                <Input value={newVal.itemName} onChange={e => setNewVal(v => ({ ...v, itemName: e.target.value }))}
                                  placeholder="e.g. Reclaimed lumber" data-testid="input-new-valuation-item" />
                              </div>
                              <div>
                                <Label className="text-xs">Fair market value ($)</Label>
                                <Input type="number" step="0.01" value={newVal.amount}
                                  onChange={e => setNewVal(v => ({ ...v, amount: e.target.value }))}
                                  placeholder="0.00" data-testid="input-new-valuation-amount" />
                              </div>
                            </div>
                            <div>
                              <Label className="text-xs">How the value was determined (optional)</Label>
                              <Input value={newVal.notes} onChange={e => setNewVal(v => ({ ...v, notes: e.target.value }))}
                                placeholder="Appraisal, invoice, catalog price…" data-testid="input-new-valuation-notes" />
                            </div>
                            <Button type="button" size="sm" onClick={handleCreateValuation}
                              disabled={creatingVal || !newValValid}
                              data-testid="btn-create-valuation">
                              {creatingVal ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                              Record &amp; approve valuation
                            </Button>
                            <p className="text-xs text-muted-foreground">
                              Records an approved fair-market-value valuation for this contractor. It can be applied once — to a contractor payment or an expense payment, never both.
                            </p>
                          </div>
                        )}
                      </div>
                    )}
                    {DESCRIPTION_REQUIRED.has(payMethod) ? (
                      <div>
                        <Label className="text-xs">Description <span className="text-red-500">*</span></Label>
                        <Input value={payDescription} onChange={e => setPayDescription(e.target.value)}
                          placeholder="Describe the trade / barter / rent credit / other payment" data-testid="input-payment-description" />
                      </div>
                    ) : (
                      <div>
                        <Label className="text-xs">Reference # (optional)</Label>
                        <Input value={payRef} onChange={e => setPayRef(e.target.value)} placeholder="Check #, transaction ID..." data-testid="input-payment-ref" />
                      </div>
                    )}
                    {payMethod === "check" ? (
                      <div className="grid grid-cols-2 gap-2">
                        <Button variant="outline" onClick={handleCutCheck} disabled={cuttingCheck} data-testid="btn-cut-check">
                          {cuttingCheck ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <FileCheck className="h-4 w-4 mr-2" />}
                          Cut Check
                        </Button>
                        <Button onClick={() => payMutation.mutate()} disabled={payMutation.isPending || !payAmount || !payRef.trim()} data-testid="btn-record-payment">
                          {payMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <DollarSign className="h-4 w-4 mr-2" />}
                          Record Check
                        </Button>
                      </div>
                    ) : (
                      <Button onClick={() => payMutation.mutate()}
                        disabled={payMutation.isPending || !payAmount ||
                          (DESCRIPTION_REQUIRED.has(payMethod) && !payDescription.trim()) ||
                          (payMethod === "trade_credit" && !payTradeCompId)}
                        className="w-full" data-testid="btn-record-payment">
                        {payMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <DollarSign className="h-4 w-4 mr-2" />}
                        Record Payment
                      </Button>
                    )}
                    <p className="text-xs text-muted-foreground">
                      Cut Check issues and prints a check now. Record Payment logs a payment made outside MyPayLink. Both reduce the invoice balance and produce a payment statement + company receipt.
                    </p>
                  </CardContent>
                </Card>
              )}
              <div>
                <h3 className="text-sm font-medium mb-3">Payment History</h3>
                {payments.length === 0 ? (
                  <p className="text-center text-muted-foreground text-sm py-4">No payments recorded yet.</p>
                ) : (
                  <div className="space-y-2">
                    {payments.map(p => (
                      <div key={p.id} className="flex justify-between items-start p-3 border rounded-lg text-sm gap-3">
                        <div className="min-w-0">
                          <p className="font-medium">{fmt(p.amount)}</p>
                          <p className="text-xs text-muted-foreground capitalize">{p.paymentMethod?.replace(/_/g, " ")} · {fmtDate(p.paidAt)}</p>
                          {p.referenceNumber && <p className="text-xs text-muted-foreground">Ref: {p.referenceNumber}</p>}
                          {p.status !== "void" && (
                            <div className="flex flex-wrap gap-x-3 gap-y-1 mt-1.5">
                              <a href={`/api/contractor-payments/${p.id}/document?copy=payee`} target="_blank" rel="noreferrer"
                                className="text-xs text-primary underline" data-testid={`link-payment-statement-${p.id}`}>View Payment Statement</a>
                              {isAdmin && (
                                <a href={`/api/contractor-payments/${p.id}/document?copy=company`} target="_blank" rel="noreferrer"
                                  className="text-xs text-primary underline" data-testid={`link-payment-receipt-${p.id}`}>Company Receipt</a>
                              )}
                            </div>
                          )}
                        </div>
                        <Badge variant="outline" className={p.status === "void" ? "text-muted-foreground" : "text-green-600"}>
                          {p.status === "void" ? "Voided" : "Recorded"}
                        </Badge>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </TabsContent>

            <TabsContent value="attachments" className="m-0 p-6 space-y-4">
              {canEditAttachments && (
                <label className="flex flex-col items-center justify-center border-2 border-dashed rounded-lg p-6 cursor-pointer hover:border-primary/50 transition-colors" data-testid="upload-invoice-attachment">
                  {attUploading ? (
                    <Loader2 className="h-8 w-8 text-muted-foreground mb-2 animate-spin" />
                  ) : (
                    <Upload className="h-8 w-8 text-muted-foreground mb-2" />
                  )}
                  <p className="text-sm text-muted-foreground">Drop files here or click to upload</p>
                  <p className="text-xs text-muted-foreground mt-1">PDFs, Word docs, and images (JPG, PNG, GIF, SVG, WebP) — up to 10MB</p>
                  <input type="file" className="hidden" accept=".pdf,.doc,.docx,.png,.jpg,.jpeg,.gif,.svg,.webp"
                    onChange={handleInvoiceAttachmentUpload} disabled={attUploading} />
                </label>
              )}
              {invoiceAttachments.length === 0 ? (
                <p className="text-center text-muted-foreground text-sm py-4">No attachments yet.</p>
              ) : (
                <div className="space-y-2">
                  {invoiceAttachments.map((att: any) => (
                    <div key={att.id} className="flex items-center justify-between p-3 border rounded-lg">
                      <div className="flex items-center gap-3">
                        <Paperclip className="h-4 w-4 text-muted-foreground" />
                        <div>
                          <p className="text-sm font-medium">{att.file_name}</p>
                          <p className="text-xs text-muted-foreground capitalize">{att.attachment_type?.replace(/_/g, " ")}</p>
                        </div>
                      </div>
                      <div className="flex gap-2">
                        <Button size="sm" variant="ghost" asChild>
                          <a href={att.file_path?.startsWith("/") ? att.file_path : `/${att.file_path}`} target="_blank" rel="noreferrer" data-testid={`btn-download-inv-att-${att.id}`}><Download className="h-4 w-4" /></a>
                        </Button>
                        {canEditAttachments && (
                          <Button size="sm" variant="ghost" onClick={async () => {
                            await apiRequest("DELETE", `/api/invoice-attachments/${att.id}`);
                            refetchInvoiceAttachments();
                          }} data-testid={`btn-delete-inv-att-${att.id}`}><Trash2 className="h-4 w-4 text-red-500" /></Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </TabsContent>

            <TabsContent value="linked" className="m-0 p-6">
              {!invoice.proposalId && !(invoice as any).contractId ? (
                <div className="text-center py-8 text-muted-foreground">
                  <FileText className="h-8 w-8 mx-auto mb-2 opacity-30" />
                  <p className="text-sm">No linked proposal or contract</p>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* Proposal status banner */}
                  {invoice.proposalId && (
                    <div className={`flex items-center gap-3 p-4 rounded-lg border ${proposalStatus === "approved" ? "border-green-300 bg-green-50 dark:bg-green-950/20" : "border-orange-300 bg-orange-50 dark:bg-orange-950/20"}`}>
                      {proposalStatus === "approved" ? <CheckCircle className="h-5 w-5 text-green-600" /> : <AlertTriangle className="h-5 w-5 text-orange-600" />}
                      <div className="flex-1 min-w-0">
                        <p className={`font-medium text-sm ${proposalStatus === "approved" ? "text-green-700" : "text-orange-700"}`}>
                          Proposal {proposalStatus === "approved" ? "Approved" : `Status: ${proposalStatus}`}
                        </p>
                        <p className={`text-xs ${proposalStatus === "approved" ? "text-green-600" : "text-orange-600"}`}>
                          {proposalStatus === "approved" ? "Payment is authorized for this invoice." : "Payment is blocked until the proposal is approved."}
                        </p>
                      </div>
                    </div>
                  )}

                  {/* Proposal document links */}
                  {invoice.proposalId && (
                    <div className="rounded-lg border p-4 space-y-3">
                      <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Approved Proposal</p>
                      <div className="flex flex-wrap gap-2">
                        <a href={`/app/contractor-hub?section=proposals&id=${invoice.proposalId}`}
                          className="inline-flex items-center gap-1.5 text-xs bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 rounded-md px-3 py-1.5 hover:bg-blue-100 dark:hover:bg-blue-900/40 transition-colors font-medium"
                          data-testid="link-linked-tab-proposal">
                          <FileText className="h-3.5 w-3.5" /> View Proposal
                        </a>
                        <a href={`/api/contractor-proposals/${invoice.proposalId}/pdf`} target="_blank" rel="noreferrer"
                          className="inline-flex items-center gap-1.5 text-xs bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 rounded-md px-3 py-1.5 hover:bg-blue-100 dark:hover:bg-blue-900/40 transition-colors font-medium"
                          data-testid="link-linked-tab-proposal-pdf">
                          <Download className="h-3.5 w-3.5" /> Proposal PDF
                        </a>
                      </div>
                    </div>
                  )}

                  {/* Contract document links */}
                  {(invoice as any).contractId && (
                    <div className="rounded-lg border p-4 space-y-3">
                      <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Signed Contract</p>
                      <div className="flex flex-wrap gap-2">
                        <a href={`/app/contractor-hub?section=contracts&id=${(invoice as any).contractId}`}
                          className="inline-flex items-center gap-1.5 text-xs bg-purple-50 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800 text-purple-700 dark:text-purple-300 rounded-md px-3 py-1.5 hover:bg-purple-100 dark:hover:bg-purple-900/40 transition-colors font-medium"
                          data-testid="link-linked-tab-contract">
                          <Briefcase className="h-3.5 w-3.5" /> View Contract
                        </a>
                        <a href={`/api/contractor-contracts/${(invoice as any).contractId}/download`} target="_blank" rel="noreferrer"
                          className="inline-flex items-center gap-1.5 text-xs bg-purple-50 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800 text-purple-700 dark:text-purple-300 rounded-md px-3 py-1.5 hover:bg-purple-100 dark:hover:bg-purple-900/40 transition-colors font-medium"
                          data-testid="link-linked-tab-contract-pdf">
                          <Download className="h-3.5 w-3.5" /> Contract PDF
                        </a>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </TabsContent>

            {isAdmin && (
              <TabsContent value="reminders" className="m-0 p-6 space-y-4">
                {!["paid", "voided", "voided_duplicate", "rejected_duplicate", "rejected"].includes(invoice.status) && (
                  <Button onClick={() => reminderMutation.mutate()} disabled={reminderMutation.isPending || !!proposalBlocked} className="w-full" variant="outline" data-testid="btn-send-reminder">
                    {reminderMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Bell className="h-4 w-4 mr-2" />}
                    Send Reminder Now
                  </Button>
                )}
                {invoice.lastReminderSentAt && (
                  <p className="text-xs text-muted-foreground text-center">Last reminder sent: {fmtDate(invoice.lastReminderSentAt)}</p>
                )}
                {reminders.length === 0 ? (
                  <p className="text-center text-muted-foreground text-sm py-4">No reminders sent yet.</p>
                ) : (
                  <div className="space-y-2">
                    {reminders.map((r: any) => (
                      <div key={r.id} className="p-3 border rounded-lg text-sm">
                        <div className="flex justify-between items-center mb-1">
                          <span className="capitalize font-medium">{r.channel} reminder</span>
                          <Badge variant={r.status === "sent" ? "default" : "destructive"} className="text-xs">{r.status}</Badge>
                        </div>
                        <p className="text-xs text-muted-foreground">{fmtDate(r.sent_at)} → {r.recipient}</p>
                      </div>
                    ))}
                  </div>
                )}
              </TabsContent>
            )}

            {isAdmin && (
              <TabsContent value="audit" className="m-0 p-6 space-y-3" data-testid="tab-content-invoice-audit">
                <p className="text-xs text-muted-foreground">Complete history of all actions on this invoice.</p>
                {auditActions.length === 0 ? (
                  <p className="text-center text-muted-foreground text-sm py-6">No audit events recorded yet.</p>
                ) : (
                  <div className="space-y-2">
                    {auditActions.map((a: any, idx: number) => {
                      const actionLabel: Record<string, string> = {
                        invoice_created: "Created",
                        invoice_submitted: "Submitted",
                        submitted: "Submitted",
                        approved: "Approved",
                        rejected: "Rejected",
                        invoice_voided: "Voided",
                        invoice_marked_duplicate: "Marked as Duplicate",
                        paid: "Paid",
                        override_requested: "Override Requested",
                        override_approved: "Override Approved",
                        deleted_draft: "Draft Deleted",
                      };
                      const label = actionLabel[a.action_type || a.actionType] || (a.action_type || a.actionType || "Action");
                      const colorClass = ["rejected", "invoice_voided", "invoice_marked_duplicate"].includes(a.action_type || a.actionType)
                        ? "border-red-200 bg-red-50 dark:bg-red-950/20"
                        : ["approved", "paid"].includes(a.action_type || a.actionType)
                        ? "border-green-200 bg-green-50 dark:bg-green-950/20"
                        : "border-border bg-muted/20";
                      return (
                        <div key={a.id || idx} className={`p-3 border rounded-lg text-sm ${colorClass}`} data-testid={`audit-row-${a.id || idx}`}>
                          <div className="flex items-center justify-between gap-2 mb-1">
                            <span className="font-medium">{label}</span>
                            <span className="text-xs text-muted-foreground">{fmtDate(a.created_at || a.createdAt)}</span>
                          </div>
                          {(a.previous_status || a.previousStatus) && (a.new_status || a.newStatus) && (
                            <p className="text-xs text-muted-foreground">
                              Status: <span className="font-medium">{a.previous_status || a.previousStatus}</span> → <span className="font-medium">{a.new_status || a.newStatus}</span>
                            </p>
                          )}
                          {(a.notes || a.note) && (
                            <p className="text-xs text-muted-foreground mt-1 italic">"{a.notes || a.note}"</p>
                          )}
                          {(a.actor_user_id || a.actorUserId) && (
                            <p className="text-xs text-muted-foreground mt-0.5">By user ID: {a.actor_user_id || a.actorUserId}</p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </TabsContent>
            )}
          </ScrollArea>
        </Tabs>
      </SheetContent>
    </Sheet>
  );
}

// ─── Contract Detail Panel ─────────────────────────────────────────────────────

function ContractDetailPanel({
  contract: initialContract, onClose, isAdmin, currentUserRole, onRefresh
}: { contract: Contract; onClose: () => void; isAdmin: boolean; currentUserRole?: string | null; onRefresh: () => void }) {
  const { toast } = useToast();
  const [tab, setTab] = useState("overview");
  const [signOpen, setSignOpen] = useState(false);
  const [signerName, setSignerName] = useState("");
  const [voidOpen, setVoidOpen] = useState(false);
  const [voidReason, setVoidReason] = useState("");
  const [activateOpen, setActivateOpen] = useState(false);
  const [activateReason, setActivateReason] = useState("");
  const [legacySendOpen, setLegacySendOpen] = useState(false);
  const [legacySendReason, setLegacySendReason] = useState("");
  const [addSignerOpen, setAddSignerOpen] = useState(false);
  const [newSignerName, setNewSignerName] = useState("");
  const [newSignerEmail, setNewSignerEmail] = useState("");
  const [newSignerRole, setNewSignerRole] = useState("reviewer");
  const [createInvoiceOpen, setCreateInvoiceOpen] = useState(false);
  const [editingSigner, setEditingSigner] = useState<Signer | null>(null);
  const [reminderMessage, setReminderMessage] = useState("Please sign this contract when you have a moment.");
  const [signerMismatchInfo, setSignerMismatchInfo] = useState<{ missingRemotely: string[]; unexpectedRemotely: string[] } | null>(null);
  const [replaceConfirmOpen, setReplaceConfirmOpen] = useState(false);

  const { data: contract, refetch } = useQuery<Contract>({
    queryKey: ["/api/contractor-contracts", initialContract.id],
    queryFn: async () => {
      const r = await fetch(`/api/contractor-contracts/${initialContract.id}`, { credentials: "include" });
      if (!r.ok) return initialContract;
      const raw = await r.json();
      return snakeToCamel(raw) as Contract;
    },
    initialData: initialContract,
    staleTime: 0,
  });

  const signers: Signer[] = (contract?.signers || []).map(snakeToCamel) as Signer[];
  const totalValue = contract?.totalValue || (contract as any)?.total_value;
  const signerEmailCount = signers.filter(s => !!s.email).length;
  const proposalId = (contract as any).proposalId || (contract as any).proposal_id;
  const proposalTitle = (contract as any).approvedProposalTitle || (contract as any).approved_proposal_title || (contract as any).proposalTitle || (contract as any).proposal_title;
  const proposalNumber = (contract as any).approvedProposalNumber || (contract as any).approved_proposal_number || (contract as any).proposalNumber || (contract as any).proposal_number;
  const invoiceId = (contract as any).invoiceId || (contract as any).invoice_id;
  const invoiceStatus = (contract as any).invoiceStatus || (contract as any).invoice_status;
  const documensoSigningUrl = (contract as any).documensoSigningUrl || (contract as any).documenso_signing_url || (contract as any).signingUrl || (contract as any).signing_url;
  const signerSigningUrl = (s: any): string | null => s?.documensoSigningUrl || s?.documenso_signing_url || null;
  // Documenso signing URLs are per-recipient (distinct token per signer). A single contract-level
  // link is only unambiguous when there's exactly one signer — for 2+ signers this is always null,
  // even if a top-level URL happens to be present, since it can't be attributed to one signer.
  // Per-signer actions (below) are the only signing-link affordance for multi-signer contracts.
  const contractLevelSigningUrl = signers.length === 1 ? (documensoSigningUrl || signerSigningUrl(signers[0])) : null;
  const signedDocumentUrl = (contract as any).signedDocumentUrl || (contract as any).signed_document_url || (contract as any).archivedDocumentUrl || ((contract as any).archivedDocumentId ? `/api/dam-documents/${(contract as any).archivedDocumentId}/download` : null);
  const usesDocumenso = !!documensoSigningUrl || !!(contract as any).documensoDocumentId || signers.some(s => !!(s as any).documensoSigningUrl || !!(s as any).documenso_signing_url || !!(s as any).documensoRecipientId || !!(s as any).documenso_recipient_id);
  const terminalSigningStatuses = ["active", "fully_signed", "completed", "void", "terminated", "expired", "canceled", "cancelled"];

  const daysUntilExpiry = contract?.endDate
    ? Math.round((new Date(contract.endDate).getTime() - Date.now()) / 86400000)
    : null;
  const isExpiringSoon = daysUntilExpiry !== null && daysUntilExpiry >= 0 && daysUntilExpiry <= 30;
  const hasUnsignedSigners = signers.some(s => ["pending", "sent", "viewed", "unsent", "draft"].includes(s.status));
  const canManageSigners = isAdmin || currentUserRole === "contractor";
  const isActiveUnsignedSigner = (signer: Signer) => ["draft", "unsent", "pending", "sent", "viewed", "failed"].includes(signer.status);
  const hasDuplicateSignerEmail = (email: string, excludeId?: string) => {
    const normalized = email.trim().toLowerCase();
    return !!normalized && signers.some(s => s.id !== excludeId && ["draft", "unsent", "pending", "sent", "viewed"].includes(s.status) && (s.email || "").trim().toLowerCase() === normalized);
  };

  const signMutation = useMutation({
    mutationFn: () => apiRequest("POST", `/api/contractor-contracts/${contract.id}/sign`, { name: signerName, role: isAdmin ? "company_rep" : "contractor" }),
    onSuccess: () => { refetch(); setSignOpen(false); toast({ title: "Contract signed" }); onRefresh(); },
    onError: (e: any) => toast({ title: e?.message || "Failed to sign", variant: "destructive" }),
  });

  const sendMutation = useMutation({
    mutationFn: () => apiRequest("POST", `/api/contractor-contracts/${contract.id}/send`, { reason: legacySendReason }),
    onSuccess: () => { refetch(); setLegacySendOpen(false); setLegacySendReason(""); toast({ title: "Contract sent for signing" }); onRefresh(); },
    onError: (e: any) => toast({ title: e?.message || "Failed to send", variant: "destructive" }),
  });

  const resendSigningMutation = useMutation({
    mutationFn: async () => (await apiRequest("POST", `/api/contractor-contracts/${contract.id}/resend-signing-request`, {})).json(),
    onSuccess: (data: any) => {
      refetch();
      const recipients = Array.isArray(data?.recipients) ? data.recipients : [];
      const accepted = data?.accepted ?? data?.sentCount ?? 0;
      const requested = data?.requested ?? data?.targetedCount ?? recipients.length ?? 0;
      const refreshed = data?.refreshed ?? recipients.filter((recipient: any) => recipient.refreshed).length;
      const recipientSummary = recipients.length
        ? recipients
            .filter((recipient: any) => !data?.success || recipient.reason || recipient.error)
            .map((recipient: any) => `${recipient.email || "unknown"}: ${recipient.reason || recipient.error || recipient.status || recipient.resendResult || "resent"}`)
            .join("; ")
        : "No pending signer recipients were targeted.";
      const title = data?.success
        ? "Documenso reminders resent"
        : accepted > 0
          ? "Documenso resend partially completed"
          : "Documenso resend needs review";
      const refreshLine = refreshed > 0 ? " Recipient mappings were refreshed automatically." : "";
      toast({
        title,
        description: `${accepted}/${requested} recipients accepted.${refreshLine} ${recipientSummary}`,
        variant: data?.success || accepted > 0 ? "default" : "destructive",
      });
      onRefresh();
    },
    onError: (e: any) => toast({ title: e?.message || "Failed to re-send signing request", variant: "destructive" }),
  });

  const sendReminderNowMutation = useMutation({
    mutationFn: async () => (await apiRequest("POST", `/api/contractor-contracts/${contract.id}/signing-reminders/send-now`, { message: reminderMessage })).json(),
    onSuccess: (data: any) => { refetch(); toast({ title: "Reminder sent", description: `${data?.sentCount ?? 0} pending signer(s) reminded.` }); },
    onError: (e: any) => toast({ title: e?.message || "Failed to send reminder", variant: "destructive" }),
  });

  const reconcileSigningMutation = useMutation({
    mutationFn: async () => (await apiRequest("POST", `/api/contractor-contracts/${contract.id}/reconcile-signing`, {})).json(),
    onSuccess: (data: any) => {
      refetch();
      const st = data?.syncResult?.status || data?.contract?.status;
      toast({ title: "Signing status refreshed", description: st ? `Contract status: ${st.replace(/_/g, " ")}` : "Pulled the latest signer status from Documenso." });
    },
    onError: (e: any) => toast({ title: e?.message || "Failed to refresh signing status", variant: "destructive" }),
  });

  const saveReminderMutation = useMutation({
    mutationFn: async (body: any) => (await apiRequest("PATCH", `/api/contractor-contracts/${contract.id}/signing-reminders`, body)).json(),
    onSuccess: () => toast({ title: "Reminder settings saved" }),
    onError: (e: any) => toast({ title: e?.message || "Failed to save reminders", variant: "destructive" }),
  });

  const sendViaDocumensoMutation = useMutation({
    mutationFn: async () => {
      // Raw fetch (not apiRequest) so a 409 signer-set-mismatch response body can be read — apiRequest
      // throws on any non-2xx before the body is available.
      const res = await fetch(`/api/contractor-contracts/${contract.id}/send-for-signature`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
        credentials: "include",
      });
      const body = await res.json().catch(() => ({}));
      if (res.status === 409 && body?.code === "documenso_signer_set_mismatch") {
        return { mismatch: true, missingRemotely: body.missingRemotely || [], unexpectedRemotely: body.unexpectedRemotely || [] };
      }
      if (!res.ok) throw new Error(body?.message || `Request failed (${res.status})`);
      return { mismatch: false, ...body };
    },
    onSuccess: (data: any) => {
      if (data?.mismatch) {
        setSignerMismatchInfo({ missingRemotely: data.missingRemotely, unexpectedRemotely: data.unexpectedRemotely });
        toast({
          title: "Signer list changed",
          description: "The signer list changed after this signing request was created. Create a replacement signing request to include the current signers.",
          variant: "destructive",
        });
        return;
      }
      setSignerMismatchInfo(null);
      refetch();
      toast({ title: "Sent via Documenso", description: "Signing request sent. Signers will receive an email with the signing link." });
      onRefresh();
    },
    onError: (e: any) => toast({ title: "Documenso send failed", description: e?.message || "Unable to send for signature", variant: "destructive" }),
  });

  const replaceSigningRequestMutation = useMutation({
    mutationFn: async () => (await apiRequest("POST", `/api/contractor-contracts/${contract.id}/replace-signing-request`, { confirm: true })).json(),
    onSuccess: (data: any) => {
      setSignerMismatchInfo(null);
      setReplaceConfirmOpen(false);
      refetch();
      toast({
        title: data?.alreadyReplaced ? "Already up to date" : "Replacement signing request created",
        description: data?.alreadyReplaced
          ? "The current signing request already matches the active signer set."
          : "A new Documenso envelope was created for the current signers.",
      });
      onRefresh();
    },
    onError: (e: any) => { toast({ title: e?.message || "Failed to create replacement signing request", variant: "destructive" }); setReplaceConfirmOpen(false); },
  });

  const activateMutation = useMutation({
    mutationFn: () => apiRequest("POST", `/api/contractor-contracts/${contract.id}/activate`, { reason: activateReason }),
    onSuccess: () => { refetch(); setActivateOpen(false); setActivateReason(""); toast({ title: "Contract activated" }); onRefresh(); },
    onError: (e: any) => toast({ title: e?.message || "Failed to activate", variant: "destructive" }),
  });

  const voidMutation = useMutation({
    mutationFn: () => apiRequest("POST", `/api/contractor-contracts/${contract.id}/void`, { reason: voidReason }),
    onSuccess: () => { refetch(); setVoidOpen(false); toast({ title: "Contract voided" }); onRefresh(); },
    onError: (e: any) => toast({ title: e?.message || "Failed to void", variant: "destructive" }),
  });

  const updateSignerMutation = useMutation({
    mutationFn: (payload: Partial<Signer> & { id: string }) => apiRequest("PATCH", `/api/contractor-contracts/${contract.id}/signers/${payload.id}`, payload),
    onSuccess: () => { refetch(); setEditingSigner(null); toast({ title: "Signer updated" }); },
    onError: (e: any) => toast({ title: e?.message || "Failed to update signer", variant: "destructive" }),
  });

  const deleteSignerMutation = useMutation({
    mutationFn: (signerId: string) => apiRequest("DELETE", `/api/contractor-contracts/${contract.id}/signers/${signerId}`, {}),
    onSuccess: () => { refetch(); toast({ title: "Signer removed or revoked" }); },
    onError: (e: any) => toast({ title: e?.message || "Failed to remove signer", variant: "destructive" }),
  });

  const replaceSignerMutation = useMutation({
    mutationFn: (payload: Partial<Signer> & { id: string }) => apiRequest("POST", `/api/contractor-contracts/${contract.id}/signers/${payload.id}/replace`, payload),
    onSuccess: () => { refetch(); setEditingSigner(null); toast({ title: "Signer replaced" }); },
    onError: (e: any) => toast({ title: e?.message || "Failed to replace signer", variant: "destructive" }),
  });

  // For the "contractor" role, identity always comes from the contract's own
  // contractor profile — never from the free-text fields below. The server
  // independently enforces this too; this just keeps the UI from offering an
  // input that would only ever be rejected.
  const contractContractorName = contract?.contractorName || "";
  const contractContractorEmail = contract?.contractorEmail || "";
  const isContractorRoleSigner = newSignerRole === "contractor";
  const addSignerMutation = useMutation({
    mutationFn: () => apiRequest("POST", `/api/contractor-contracts/${contract.id}/signers`, isContractorRoleSigner
      ? { name: contractContractorName, email: contractContractorEmail, role: newSignerRole, workerId: contract.contractorId }
      : { name: newSignerName, email: newSignerEmail, role: newSignerRole }),
    onSuccess: () => { refetch(); setAddSignerOpen(false); setNewSignerName(""); setNewSignerEmail(""); toast({ title: "Signer added" }); },
    onError: (e: any) => toast({ title: e?.message || "Failed to add signer", variant: "destructive" }),
  });

  const resendSignerMutation = useMutation({
    mutationFn: (signerId: string) => apiRequest("POST", `/api/contractor-contracts/${contract.id}/signers/${signerId}/resend`, {}),
    onSuccess: () => { refetch(); toast({ title: "Signer request resent" }); },
    onError: (e: any) => toast({ title: e?.message || "Failed to resend signer request", variant: "destructive" }),
  });

  const canSend = isAdmin && contract.status === "draft";
  const canShowSignatureActions = canShowContractSignatureActions(currentUserRole, contract.status);
  const canSendViaDocumenso = canShowSignatureActions;
  const documensoDisabledReason = getDocumensoDisabledReason({
    role: currentUserRole,
    // A draft with no signers can still be sent: the server adds the contractor and the company's authorized signer.
    signerCount: signers.length || (contract.status === "draft" ? 1 : 0),
    signerEmailCount: signers.length ? signerEmailCount : contract.status === "draft" ? 1 : 0,
    isPending: sendViaDocumensoMutation.isPending,
  });
  // Manual Activate is reserved for imported/manual (non-Documenso) contracts — a Documenso-backed
  // contract activates automatically once signing is verified (see activateContractAfterVerifiedCompletion
  // server-side). Offering manual Activate here as a "stuck" workaround was the root cause of one of
  // the live sync defects, so it is hidden entirely once usesDocumenso is true.
  const canActivate = canManuallyActivateContract({ role: currentUserRole, status: contract.status, documensoManaged: usesDocumenso });
  const canVoid = isAdmin && !["void", "terminated"].includes(contract.status);
  const canSign = canShowSignatureActions && !usesDocumenso;
  const canCreateInvoice = ["active", "fully_signed", "completed"].includes(contract.status) && !invoiceId;
  const canResendSigningRequest = canShowSignatureActions && !terminalSigningStatuses.includes(contract.status) && ["sent", "awaiting_signatures", "partially_signed", "pending"].includes(contract.status) && signers.some(s => ["pending", "sent", "viewed", "unsent", "draft"].includes(s.status));
  // Legacy/manual actions (non-Documenso "Send for Signing" and "Sign Internally") are only ever
  // relevant for contracts with no Documenso data at all — once Documenso is in play, "Send via
  // Documenso" is the single normal signing action.
  const showLegacyActionsMenu = isAdmin && !usesDocumenso && (canSend || canSign);
  const canShowDocumensoLaunch = !!contractLevelSigningUrl && !["completed", "fully_signed", "void", "terminated"].includes(contract.status);

  return (
    <Sheet open onOpenChange={v => !v && onClose()}>
      <SheetContent side="right" className="!w-screen !max-w-none sm:!max-w-2xl p-0 flex flex-col" data-testid="sheet-contract-detail">
        <SheetHeader className="shrink-0 px-6 py-4 border-b">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <SheetTitle className="text-base leading-tight">{contract.title || "Contract"}</SheetTitle>
              <div className="flex items-center gap-2 mt-1 flex-wrap">
                {contract.contractNumber && <span className="text-xs text-muted-foreground font-mono">{contract.contractNumber}</span>}
                <ContractBadge status={contract.status} />
                {isExpiringSoon && <span className="text-xs bg-orange-100 text-orange-700 rounded px-1.5 py-0.5">Expiring in {daysUntilExpiry}d</span>}
              </div>
              <WorkflowNote workflow={(contract as any).workflow} viewer={isAdmin ? "administrator" : "contractor"} showContractLink={false} />
            </div>
            <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
              {/* Single primary signing action. */}
              {canSendViaDocumenso && (
                <Button
                  size="sm"
                  className="bg-blue-600 hover:bg-blue-700 text-white"
                  onClick={() => sendViaDocumensoMutation.mutate()}
                  disabled={sendViaDocumensoMutation.isPending || !!documensoDisabledReason}
                  data-testid="btn-send-via-documenso"
                  title={documensoDisabledReason || "Email this contract for signature via Documenso"}
                >
                  <PenLine className="h-3.5 w-3.5 mr-1" /> {sendViaDocumensoMutation.isPending ? "Sending…" : "Send via Documenso"}
                </Button>
              )}
              {canActivate && (
                <Button size="sm" variant="outline" className="border-green-300 text-green-700" onClick={() => setActivateOpen(true)} data-testid="btn-activate-contract">
                  <CheckCircle className="h-3.5 w-3.5 mr-1" /> Activate
                </Button>
              )}
              {canCreateInvoice && (
                <Button size="sm" variant="outline" onClick={() => setCreateInvoiceOpen(true)} data-testid="btn-create-invoice-from-contract">
                  <FilePlus className="h-3.5 w-3.5 mr-1" /> Create Invoice
                </Button>
              )}
              {canShowDocumensoLaunch && (
                <a href={contractLevelSigningUrl || undefined} target="_blank" rel="noreferrer" data-testid="link-sign-with-documenso">
                  <Button size="sm" variant="outline" className="border-teal-300 text-teal-700">
                    <ExternalLink className="h-3.5 w-3.5 mr-1" /> Sign with Documenso
                  </Button>
                </a>
              )}
              {canResendSigningRequest && (
                <Button size="sm" variant="outline" onClick={() => resendSigningMutation.mutate()} disabled={resendSigningMutation.isPending || signerEmailCount === 0} data-testid="btn-resend-signing-request">
                  <RefreshCw className="h-3.5 w-3.5 mr-1" /> Re-send signing request
                </Button>
              )}
              <a href={`/api/contractor-contracts/${contract.id}/download`} target="_blank" rel="noreferrer" data-testid="btn-download-contract">
                <Button size="sm" variant="ghost" title="Download contract PDF">
                  <Download className="h-3.5 w-3.5 mr-1" /> Download PDF
                </Button>
              </a>
              {/* Overflow: legacy/manual actions (non-Documenso contracts only) and destructive Void. */}
              {(showLegacyActionsMenu || canVoid) && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="sm" variant="ghost" data-testid="btn-contract-more-actions"><MoreHorizontal className="h-3.5 w-3.5" /></Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {showLegacyActionsMenu && canSend && (
                      <DropdownMenuItem data-testid="btn-send-contract" onClick={() => setLegacySendOpen(true)}>
                        <Send className="h-3.5 w-3.5 mr-2" /> Send for Signing (legacy/manual)
                      </DropdownMenuItem>
                    )}
                    {showLegacyActionsMenu && canSign && (
                      <DropdownMenuItem data-testid="btn-sign-contract" onClick={() => setSignOpen(true)}>
                        <CheckSquare className="h-3.5 w-3.5 mr-2" /> Sign Internally (legacy/manual)
                      </DropdownMenuItem>
                    )}
                    {canVoid && (
                      <DropdownMenuItem data-testid="btn-void-contract" className="text-red-600 focus:text-red-600" onClick={() => setVoidOpen(true)}>
                        <XCircle className="h-3.5 w-3.5 mr-2" /> Void
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          </div>
        </SheetHeader>

        <Tabs value={tab} onValueChange={setTab} className="flex flex-col flex-1 min-h-0">
          <TabsList className="shrink-0 w-full rounded-none border-b bg-transparent h-auto p-0 justify-start gap-0">
            {[["overview","Overview"],["signers","Signers"],["terms","Terms"]].map(([v, l]) => (
              <TabsTrigger key={v} value={v} className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary px-4 py-2.5 text-sm font-medium">{l}</TabsTrigger>
            ))}
          </TabsList>
          <ScrollArea className="flex-1">
            <TabsContent value="overview" className="m-0 p-6 space-y-5">
              {/* Reminders */}
              {isExpiringSoon && (
                <div className="p-3 bg-orange-50 dark:bg-orange-950/30 border border-orange-200 dark:border-orange-800 rounded-lg flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 text-orange-600 shrink-0" />
                  <p className="text-sm text-orange-700 dark:text-orange-400">This contract expires in <strong>{daysUntilExpiry} day{daysUntilExpiry !== 1 ? "s" : ""}</strong>.</p>
                </div>
              )}
              {hasUnsignedSigners && ["sent","partially_signed"].includes(contract.status) && (
                <div className="p-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-lg flex items-center gap-2">
                  <Clock className="h-4 w-4 text-amber-600 shrink-0" />
                  <p className="text-sm text-amber-700 dark:text-amber-400">Awaiting signatures from {signers.filter(s => ["pending", "sent", "viewed"].includes(s.status)).length} signer(s).</p>
                </div>
              )}

              {/* Key fields */}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <p className="text-xs text-muted-foreground">Contract Value</p>
                  <p className="font-semibold text-lg">{fmt(totalValue)}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Type</p>
                  <p className="text-sm capitalize">{contract.contractType || "Service"}</p>
                </div>
                {contract.startDate && (
                  <div>
                    <p className="text-xs text-muted-foreground">Start Date</p>
                    <p className="text-sm">{fmtDate(contract.startDate)}</p>
                  </div>
                )}
                {contract.endDate && (
                  <div>
                    <p className="text-xs text-muted-foreground">End Date</p>
                    <p className="text-sm">{fmtDate(contract.endDate)}</p>
                  </div>
                )}
                {contract.paymentTerms && (
                  <div>
                    <p className="text-xs text-muted-foreground">Payment Terms</p>
                    <p className="text-sm">{contract.paymentTerms}</p>
                  </div>
                )}
                {contract.currency && (
                  <div>
                    <p className="text-xs text-muted-foreground">Currency</p>
                    <p className="text-sm">{contract.currency}</p>
                  </div>
                )}
                {contract.sentAt && (
                  <div>
                    <p className="text-xs text-muted-foreground">Sent At</p>
                    <p className="text-sm">{fmtDate(contract.sentAt)}</p>
                  </div>
                )}
                {contract.fullySignedAt && (
                  <div>
                    <p className="text-xs text-muted-foreground">Fully Signed</p>
                    <p className="text-sm">{fmtDate(contract.fullySignedAt)}</p>
                  </div>
                )}
              </div>

              {documensoDisabledReason && canSendViaDocumenso && (
                <div className="p-3 bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 rounded-lg text-sm text-blue-700 dark:text-blue-300" data-testid="alert-documenso-disabled-reason">
                  {documensoDisabledReason}
                </div>
              )}

              {signerMismatchInfo && (
                <div className="p-3 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 rounded-lg space-y-2 text-sm" data-testid="alert-documenso-signer-mismatch">
                  <p className="text-red-700 dark:text-red-400 font-medium">The signer list changed after this signing request was created. Create a replacement signing request to include the current signers.</p>
                  {signerMismatchInfo.missingRemotely.length > 0 && <p className="text-xs text-red-600">Missing remotely: {signerMismatchInfo.missingRemotely.join(", ")}</p>}
                  {signerMismatchInfo.unexpectedRemotely.length > 0 && <p className="text-xs text-red-600">Unexpected remotely: {signerMismatchInfo.unexpectedRemotely.join(", ")}</p>}
                  {canSendViaDocumenso && !replaceConfirmOpen && (
                    <Button size="sm" variant="destructive" onClick={() => setReplaceConfirmOpen(true)} data-testid="btn-create-replacement-signing-request">Create Replacement Signing Request</Button>
                  )}
                  {canSendViaDocumenso && replaceConfirmOpen && (
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs text-red-700 dark:text-red-400">This creates a new Documenso envelope for the current signers; any prior signing link becomes invalid. Continue?</span>
                      <Button size="sm" variant="destructive" onClick={() => replaceSigningRequestMutation.mutate()} disabled={replaceSigningRequestMutation.isPending} data-testid="btn-confirm-replacement-signing-request">Confirm &amp; Create</Button>
                      <Button size="sm" variant="ghost" onClick={() => setReplaceConfirmOpen(false)} data-testid="btn-cancel-replacement-signing-request">Cancel</Button>
                    </div>
                  )}
                </div>
              )}

              <div className="p-4 border rounded-lg space-y-3" data-testid="panel-documenso-signing-workflow">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold flex items-center gap-2"><PenLine className="h-4 w-4" /> Documenso signing</h3>
                    <p className="text-xs text-muted-foreground">Progress and status only — use the header action bar above to send, sign, or re-send.</p>
                  </div>
                  <Badge variant="outline" data-testid="badge-documenso-status">{contract.status}</Badge>
                </div>
                <div className="flex flex-wrap gap-2">
                  {usesDocumenso && !terminalSigningStatuses.includes(contract.status) && (
                    <Button size="sm" variant="outline" onClick={() => reconcileSigningMutation.mutate()} disabled={reconcileSigningMutation.isPending} data-testid="btn-refresh-signing-status">
                      {reconcileSigningMutation.isPending ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5 mr-1" />} Refresh status
                    </Button>
                  )}
                  {signers.length <= 1 && (
                    <Button size="sm" variant="outline" onClick={() => navigator.clipboard?.writeText(contractLevelSigningUrl || window.location.href)} disabled={!contractLevelSigningUrl} data-testid="btn-copy-signing-link"><Copy className="h-3.5 w-3.5 mr-1" /> Copy signing link</Button>
                  )}
                  {signedDocumentUrl && <a href={signedDocumentUrl} target="_blank" rel="noreferrer" data-testid="link-view-signed-document"><Button size="sm" variant="outline">View signed document</Button></a>}
                </div>
                <div className="space-y-1">
                  {signers.map(s => {
                    const url = signerSigningUrl(s);
                    return (
                      <div key={s.id} className="flex items-center justify-between text-xs" data-testid={`documenso-signer-status-${s.id}`}>
                        <span>{s.name || s.email} {s.email ? `• ${s.email}` : ""} • {(s.role || "signer").replace(/_/g, " ")}</span>
                        <span className="flex items-center gap-2">
                          <span className="capitalize">{s.status}{s.signedAt ? ` • signed ${fmtDate(s.signedAt)}` : ""}</span>
                          {signers.length > 1 && (
                            <Button size="sm" variant="ghost" className="h-6 px-2" onClick={() => url && navigator.clipboard?.writeText(url)} disabled={!url} data-testid={`btn-copy-signing-link-${s.id}`} title="Copy this signer's signing link">
                              <Copy className="h-3 w-3" />
                            </Button>
                          )}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="p-4 border rounded-lg space-y-3" data-testid="panel-signing-reminders">
                <h3 className="text-sm font-semibold flex items-center gap-2"><Bell className="h-4 w-4" /> Signing reminders</h3>
                <div className="grid grid-cols-2 gap-3">
                  <Select defaultValue="daily" onValueChange={v => saveReminderMutation.mutate({ frequency: v })}><SelectTrigger data-testid="select-reminder-frequency"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="daily">Daily</SelectItem><SelectItem value="every_2_days">Every 2 days</SelectItem><SelectItem value="weekly">Weekly</SelectItem><SelectItem value="custom">Custom interval in days</SelectItem></SelectContent></Select>
                  <Select defaultValue="all_pending" onValueChange={v => saveReminderMutation.mutate({ recipients: v })}><SelectTrigger data-testid="select-reminder-recipients"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all_pending">All pending signers</SelectItem><SelectItem value="selected_signer">Selected signer</SelectItem><SelectItem value="contractor">Contractor</SelectItem><SelectItem value="internal_copy">Internal admin/manager copy</SelectItem></SelectContent></Select>
                </div>
                <Textarea value={reminderMessage} onChange={e => setReminderMessage(e.target.value)} data-testid="textarea-reminder-message" />
                <div className="flex gap-2"><Button size="sm" variant="outline" onClick={() => saveReminderMutation.mutate({ enabled: true, message: reminderMessage })} disabled={!canResendSigningRequest} data-testid="btn-enable-reminders">Enable reminders</Button><Button size="sm" variant="outline" onClick={() => saveReminderMutation.mutate({ enabled: false })} data-testid="btn-disable-reminders">Disable reminders</Button><Button size="sm" onClick={() => sendReminderNowMutation.mutate()} disabled={sendReminderNowMutation.isPending || !canResendSigningRequest} data-testid="btn-send-reminder-now">Send reminder now</Button></div>
                <p className="text-xs text-muted-foreground">Next reminder send date and last reminder sent date are shown after reminders are configured.</p>
              </div>

              {proposalId && (
                <div className="p-3 border rounded-lg flex items-center justify-between" data-testid="panel-approved-proposal-link">
                  <div><p className="text-xs text-muted-foreground">Approved Proposal</p><p className="text-sm font-medium">{proposalTitle || proposalNumber || proposalId}</p></div>
                  <a href={buildContractorHubProposalRoute(proposalId)} data-testid="link-view-approved-proposal"><Button size="sm" variant="outline">View Approved Proposal</Button></a>
                </div>
              )}

              <div className="p-3 border rounded-lg flex items-center justify-between" data-testid="panel-contract-invoice-status">
                <div><p className="text-xs text-muted-foreground">Invoice status</p><p className="text-sm font-medium">{invoiceId ? (invoiceStatus || "Created") : ((contract as any).invoiceAutoCreateError || "No invoice yet")}</p></div>
                {invoiceId ? <a href={buildContractorHubInvoiceRoute(invoiceId)} data-testid="link-view-contract-invoice"><Button size="sm" variant="outline">View Invoice</Button></a> : <Button size="sm" variant="outline" onClick={() => setCreateInvoiceOpen(true)} data-testid="btn-retry-create-invoice">Create Invoice</Button>}
              </div>

              {contract.description && (
                <div>
                  <p className="text-xs text-muted-foreground mb-1">Description</p>
                  <p className="text-sm whitespace-pre-wrap">{contract.description}</p>
                </div>
              )}
              {contract.scopeOfWork && (
                <div>
                  <p className="text-xs text-muted-foreground mb-1">Scope of Work</p>
                  <div className="p-3 bg-muted/30 rounded-lg text-sm whitespace-pre-wrap">{contract.scopeOfWork}</div>
                </div>
              )}
              {contract.tradeDetails && (
                <div>
                  <p className="text-xs text-muted-foreground mb-1">Trade / Non-Cash Details</p>
                  <p className="text-sm whitespace-pre-wrap">{contract.tradeDetails}</p>
                </div>
              )}
              {((contract as any).proposalId || (contract as any).archivedDocumentId || (contract as any).archivedToDocumentsAt) && (
                <div className="flex items-center gap-2 flex-wrap pt-1" data-testid="div-contract-traceability">
                  {(contract as any).proposalId && (
                    <span className="inline-flex items-center gap-1.5 text-xs bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 rounded-full px-3 py-1" data-testid="chip-contract-source-proposal">
                      <FileText className="h-3 w-3" /> Source Proposal
                    </span>
                  )}
                  {(contract as any).archivedDocumentId && (
                    <a href={`/api/dam-documents/${(contract as any).archivedDocumentId}/download`} target="_blank" rel="noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs bg-slate-50 dark:bg-slate-900/30 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 rounded-full px-3 py-1 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors" data-testid="link-view-pdf-contract">
                      <ExternalLink className="h-3 w-3" /> View PDF in Documents
                    </a>
                  )}
                </div>
              )}
              {contract.voidReason && (
                <div className="p-3 bg-red-50 dark:bg-red-950/30 rounded-lg border border-red-200 dark:border-red-800">
                  <p className="text-xs font-medium text-red-700 dark:text-red-400 mb-1">Void Reason</p>
                  <p className="text-sm text-red-700 dark:text-red-400">{contract.voidReason}</p>
                </div>
              )}
            </TabsContent>

            <TabsContent value="signers" className="m-0 p-6 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold">Signers</h3>
                  <p className="text-xs text-muted-foreground">{signers.filter(s => s.status === "signed").length} of {signers.length} signed</p>
                </div>
                {canManageSigners && !["void","fully_signed","terminated","completed"].includes(contract.status) && (
                  <Button size="sm" variant="outline" onClick={() => setAddSignerOpen(true)} data-testid="btn-add-signer">
                    <Plus className="h-3.5 w-3.5 mr-1" /> Add Signer
                  </Button>
                )}
              </div>

              {signers.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground border border-dashed rounded-lg">
                  <Users className="h-8 w-8 mx-auto mb-2 opacity-30" />
                  <p className="text-sm">No signers registered yet</p>
                  {canManageSigners && <p className="text-xs mt-1">Add signers or send the contract for signing</p>}
                </div>
              ) : (
                <div className="space-y-3">
                  {signers.map((signer, idx) => (
                    <div key={signer.id} className="flex items-start gap-3 p-3 rounded-lg border bg-muted/20" data-testid={`row-signer-${signer.id}`}>
                      <div className={cn(
                        "h-8 w-8 rounded-full flex items-center justify-center shrink-0 text-xs font-bold",
                        signer.status === "signed" ? "bg-green-100 text-green-700" :
                        signer.status === "declined" ? "bg-red-100 text-red-700" :
                        "bg-gray-100 text-gray-500"
                      )}>
                        {signer.status === "signed" ? "✓" : signer.status === "declined" ? "✗" : idx + 1}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium">{signer.name}</p>
                        {signer.email && <p className="text-xs text-muted-foreground">{signer.email}</p>}
                        <p className="text-xs text-muted-foreground capitalize">{signer.role?.replace(/_/g, " ") || "Reviewer"}</p>
                        {signer.lastSentAt && <p className="text-xs text-muted-foreground">Last sent {fmtDate(signer.lastSentAt)}</p>}
                        {hasDuplicateSignerEmail(signer.email || "", signer.id) && isActiveUnsignedSigner(signer) && (
                          <p className="text-xs text-red-600" data-testid={`text-duplicate-signer-${signer.id}`}>Duplicate pending signer email</p>
                        )}
                      </div>
                      <div className="text-right shrink-0">
                        <span className={cn(
                          "inline-flex items-center px-2 py-0.5 rounded text-xs font-medium",
                          signer.status === "signed" ? "bg-green-100 text-green-700" :
                          ["declined","failed"].includes(signer.status) ? "bg-red-100 text-red-700" :
                          signer.status === "canceled" ? "bg-slate-100 text-slate-700" :
                          "bg-yellow-100 text-yellow-700"
                        )}>
                          {signer.status === "signed" ? "Signed" : signer.status === "declined" ? "Declined" : signer.status === "canceled" ? "Canceled" : signer.status === "failed" ? "Failed" : signer.status === "sent" ? "Sent" : signer.status === "viewed" ? "Viewed" : "Pending"}
                        </span>
                        {signer.signedAt && <p className="text-xs text-muted-foreground mt-1">{fmtDate(signer.signedAt)}</p>}
                        {signer.status === "signed" && <p className="text-xs text-muted-foreground mt-1" data-testid={`text-signer-locked-${signer.id}`}>Signed — cannot edit</p>}
                        {canManageSigners && isActiveUnsignedSigner(signer) && !["fully_signed","completed","void","terminated"].includes(contract.status) && (
                          <div className="flex gap-1 mt-2 justify-end">
                            <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => setEditingSigner(signer)} data-testid={`btn-edit-signer-${signer.id}`}>Edit/Reassign</Button>
                            <Button size="sm" variant="ghost" className="h-7 px-2 text-red-600" onClick={() => deleteSignerMutation.mutate(signer.id)} data-testid={`btn-delete-signer-${signer.id}`}>Delete/remove</Button>
                            <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => resendSignerMutation.mutate(signer.id)} disabled={terminalSigningStatuses.includes(contract.status) || signer.status === "signed"} data-testid={`btn-resend-signer-${signer.id}`}>Resend</Button>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* "Sign Internally (legacy/manual)" lives only in the header overflow menu now —
                  this tab no longer duplicates it (see Overlap #6 in the action-location audit). */}
            </TabsContent>

            <TabsContent value="terms" className="m-0 p-6 space-y-4">
              {contract.specialTerms && (
                <div>
                  <p className="text-xs text-muted-foreground mb-1">Special Terms</p>
                  <div className="p-3 bg-muted/30 rounded-lg text-sm whitespace-pre-wrap">{contract.specialTerms}</div>
                </div>
              )}
              {contract.bodyMarkdown && (
                <div>
                  <p className="text-xs text-muted-foreground mb-1">Contract Body</p>
                  <div className="p-3 bg-muted/30 rounded-lg text-sm whitespace-pre-wrap font-mono text-xs">{contract.bodyMarkdown}</div>
                </div>
              )}
              {!contract.specialTerms && !contract.bodyMarkdown && (
                <div className="text-center py-8 text-muted-foreground">
                  <FileText className="h-8 w-8 mx-auto mb-2 opacity-30" />
                  <p className="text-sm">No additional terms added</p>
                </div>
              )}
            </TabsContent>
          </ScrollArea>
        </Tabs>

        {/* Sign Dialog */}
        <Dialog open={signOpen} onOpenChange={v => !v && setSignOpen(false)}>
          <DialogContent data-testid="dialog-sign-contract">
            <DialogHeader><DialogTitle>Sign Contract</DialogTitle></DialogHeader>
            <div className="space-y-4 py-2">
              <p className="text-sm text-muted-foreground">By signing, you agree to the terms of this contract.</p>
              <div className="p-4 border-2 border-dashed rounded-lg bg-muted/20">
                <p className="text-xs text-muted-foreground mb-2">Type your full legal name to sign</p>
                <Input
                  value={signerName}
                  onChange={e => setSignerName(e.target.value)}
                  placeholder="Your full name"
                  className="font-cursive text-lg"
                  data-testid="input-signer-name"
                />
                {signerName && (
                  <p className="mt-2 text-lg italic text-muted-foreground font-serif">{signerName}</p>
                )}
              </div>
              <p className="text-xs text-muted-foreground">Signed electronically on {new Date().toLocaleDateString()}</p>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setSignOpen(false)}>Cancel</Button>
              <Button className="bg-teal-600 hover:bg-teal-700 text-white" onClick={() => signMutation.mutate()} disabled={signMutation.isPending || !signerName.trim()} data-testid="btn-confirm-sign">
                {signMutation.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <CheckSquare className="h-4 w-4 mr-1" />}
                Confirm Signature
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Void Dialog */}
        <Dialog open={voidOpen} onOpenChange={v => !v && setVoidOpen(false)}>
          <DialogContent data-testid="dialog-void-contract">
            <DialogHeader><DialogTitle>Void Contract</DialogTitle></DialogHeader>
            <div className="space-y-3 py-2">
              <p className="text-sm text-muted-foreground">This action cannot be undone. Please provide a reason for voiding this contract.</p>
              <Textarea value={voidReason} onChange={e => setVoidReason(e.target.value)} placeholder="Reason for voiding..." rows={3} data-testid="textarea-void-reason" />
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setVoidOpen(false)}>Cancel</Button>
              <Button variant="destructive" onClick={() => voidMutation.mutate()} disabled={voidMutation.isPending || !voidReason.trim()} data-testid="btn-confirm-void">
                {voidMutation.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : null}
                Void Contract
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Activate Dialog (imported/manual contracts only — Documenso contracts activate automatically) */}
        <Dialog open={activateOpen} onOpenChange={v => !v && setActivateOpen(false)}>
          <DialogContent data-testid="dialog-activate-contract">
            <DialogHeader><DialogTitle>Activate Contract</DialogTitle></DialogHeader>
            <div className="space-y-3 py-2">
              <p className="text-sm text-muted-foreground">This contract has no Documenso signing data. Provide a reason confirming the required signing evidence is already recorded before activating manually.</p>
              <Textarea value={activateReason} onChange={e => setActivateReason(e.target.value)} placeholder="Reason for manual activation..." rows={3} data-testid="textarea-activate-reason" />
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setActivateOpen(false)}>Cancel</Button>
              <Button className="bg-green-600 hover:bg-green-700 text-white" onClick={() => activateMutation.mutate()} disabled={activateMutation.isPending || !activateReason.trim()} data-testid="btn-confirm-activate">
                {activateMutation.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : null}
                Activate Contract
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Legacy Send Dialog (non-Documenso contracts only) */}
        <Dialog open={legacySendOpen} onOpenChange={v => !v && setLegacySendOpen(false)}>
          <DialogContent data-testid="dialog-legacy-send-contract">
            <DialogHeader><DialogTitle>Send for Signing (legacy/manual)</DialogTitle></DialogHeader>
            <div className="space-y-3 py-2">
              <p className="text-sm text-muted-foreground">This bypasses Documenso. Provide a reason this contract is being sent through the legacy/manual path instead of Send via Documenso.</p>
              <Textarea value={legacySendReason} onChange={e => setLegacySendReason(e.target.value)} placeholder="Reason for using legacy send..." rows={3} data-testid="textarea-legacy-send-reason" />
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setLegacySendOpen(false)}>Cancel</Button>
              <Button onClick={() => sendMutation.mutate()} disabled={sendMutation.isPending || !legacySendReason.trim()} data-testid="btn-confirm-legacy-send">
                {sendMutation.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : null}
                Send for Signing
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Add Signer Dialog */}
        <Dialog open={addSignerOpen} onOpenChange={v => !v && setAddSignerOpen(false)}>
          <DialogContent data-testid="dialog-add-signer">
            <DialogHeader><DialogTitle>Add Signer</DialogTitle></DialogHeader>
            <div className="space-y-3 py-2">
              <div className="space-y-1.5">
                <Label>Role</Label>
                <Select value={newSignerRole} onValueChange={setNewSignerRole}>
                  <SelectTrigger data-testid="select-new-signer-role"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="contractor">Contractor</SelectItem>
                    <SelectItem value="company_rep">Company Representative</SelectItem>
                    <SelectItem value="reviewer">Reviewer</SelectItem>
                    <SelectItem value="witness">Witness</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {isContractorRoleSigner ? (
                <div className="rounded-md border bg-muted/30 p-3 space-y-1" data-testid="text-contractor-signer-derived">
                  <p className="text-xs font-medium text-muted-foreground">Derived from the contractor record — cannot be changed here</p>
                  <p className="text-sm font-medium">{contractContractorName || "Unknown contractor"}</p>
                  <p className="text-sm text-muted-foreground">{contractContractorEmail || "No email on file"}</p>
                  {!contractContractorEmail && (
                    <p className="text-xs text-red-600">This contractor has no email on file. Add one to the contractor's profile before requesting a signature.</p>
                  )}
                  {hasDuplicateSignerEmail(contractContractorEmail) && <p className="text-xs text-red-600" data-testid="text-add-signer-duplicate">This signer is already assigned to this contract.</p>}
                </div>
              ) : (
                <>
                  <div className="space-y-1.5">
                    <Label>Full Name</Label>
                    <Input value={newSignerName} onChange={e => setNewSignerName(e.target.value)} placeholder="John Doe" data-testid="input-new-signer-name" />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Email</Label>
                    <Input type="email" value={newSignerEmail} onChange={e => setNewSignerEmail(e.target.value)} placeholder="john@example.com" data-testid="input-new-signer-email" />
                    {hasDuplicateSignerEmail(newSignerEmail) && <p className="text-xs text-red-600" data-testid="text-add-signer-duplicate">This signer is already assigned to this contract.</p>}
                  </div>
                </>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setAddSignerOpen(false)}>Cancel</Button>
              <Button
                onClick={() => addSignerMutation.mutate()}
                disabled={
                  addSignerMutation.isPending ||
                  (isContractorRoleSigner
                    ? !contractContractorEmail || hasDuplicateSignerEmail(contractContractorEmail)
                    : !newSignerName.trim() || hasDuplicateSignerEmail(newSignerEmail))
                }
                data-testid="btn-confirm-add-signer"
              >
                {addSignerMutation.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : null}
                Add Signer
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>


        <Dialog open={!!editingSigner} onOpenChange={v => !v && setEditingSigner(null)}>
          <DialogContent data-testid="dialog-edit-signer">
            <DialogHeader><DialogTitle>Reassign pending signer</DialogTitle></DialogHeader>
            {editingSigner && <div className="space-y-3 py-2">
              <p className="text-xs text-muted-foreground">This only changes the unsigned signer request and does not create a duplicate signer row.</p>
              <Input value={editingSigner.name || ""} onChange={e => setEditingSigner({ ...editingSigner, name: e.target.value })} data-testid="input-edit-signer-name" />
              <Input type="email" value={editingSigner.email || ""} onChange={e => setEditingSigner({ ...editingSigner, email: e.target.value })} data-testid="input-edit-signer-email" />
              {hasDuplicateSignerEmail(editingSigner.email || "", editingSigner.id) && <p className="text-xs text-red-600" data-testid="text-edit-signer-duplicate">This signer is already assigned to this contract.</p>}
              <Select value={editingSigner.role || "contractor"} onValueChange={v => setEditingSigner({ ...editingSigner, role: v })}><SelectTrigger data-testid="select-edit-signer-role"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="contractor">Contractor</SelectItem><SelectItem value="company_rep">Company Representative</SelectItem><SelectItem value="reviewer">Reviewer</SelectItem><SelectItem value="witness">Witness</SelectItem></SelectContent></Select>
              <Input type="number" value={editingSigner.order || 1} onChange={e => setEditingSigner({ ...editingSigner, order: Number(e.target.value) })} data-testid="input-edit-signer-order" />
              <Select value={editingSigner.isRequired === false ? "optional" : "required"} onValueChange={v => setEditingSigner({ ...editingSigner, isRequired: v === "required" })}><SelectTrigger data-testid="select-edit-signer-required"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="required">Required</SelectItem><SelectItem value="optional">Optional</SelectItem></SelectContent></Select>
            </div>}
            <DialogFooter>
              <Button variant="outline" onClick={() => setEditingSigner(null)}>Cancel</Button>
              <Button disabled={!editingSigner || hasDuplicateSignerEmail(editingSigner.email || "", editingSigner.id)} onClick={() => editingSigner && updateSignerMutation.mutate(editingSigner)} data-testid="btn-confirm-edit-signer">Save reassignment</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Create Invoice from Contract */}
        {createInvoiceOpen && (
          <CreateInvoiceFromContractDialog
            contract={contract}
            isAdmin={isAdmin}
            onClose={() => setCreateInvoiceOpen(false)}
            onSuccess={() => {
              setCreateInvoiceOpen(false);
              queryClient.invalidateQueries({ queryKey: ["/api/contractor-invoices"] });
              toast({ title: "Invoice created" });
            }}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

// ─── Create Invoice from Contract Dialog ──────────────────────────────────────

function CreateInvoiceFromContractDialog({
  contract, isAdmin, onClose, onSuccess
}: { contract: Contract; isAdmin: boolean; onClose: () => void; onSuccess: () => void }) {
  const { toast } = useToast();
  const totalValue = parseFloat(String(contract.totalValue || (contract as any)?.total_value || "0"));
  const [invoiceTitle, setInvoiceTitle] = useState(`Invoice — ${contract.title || ""}`);
  const [amount, setAmount] = useState(String(totalValue || ""));
  const [invoiceDate, setInvoiceDate] = useState(new Date().toISOString().split("T")[0]);
  const [dueDate, setDueDate] = useState("");
  const [notes, setNotes] = useState("");
  const [overrideMode, setOverrideMode] = useState(false);
  const [overrideReason, setOverrideReason] = useState("");
  const [templateId, setTemplateId] = useState<string>("");

  const { data: templates = [] } = useQuery<any[]>({
    queryKey: ["/api/contractor-templates", "invoice"],
    queryFn: async () => {
      const r = await fetch("/api/contractor-templates?templateType=invoice", { credentials: "include" });
      return r.ok ? r.json() : [];
    },
  });
  const invoiceTemplates = templates.filter(t => (t.template_type || t.templateType) === "invoice");

  // Default to first available invoice template once loaded
  useEffect(() => {
    if (!templateId && invoiceTemplates.length > 0) {
      const def = invoiceTemplates.find(t => t.is_default || t.isDefault) || invoiceTemplates[0];
      setTemplateId(def.id);
    }
  }, [invoiceTemplates, templateId]);

  const amountNum = parseFloat(amount || "0");
  const exceedsBudget = totalValue > 0 && amountNum > totalValue;

  const mutation = useMutation({
    mutationFn: async () => {
      if (isAdmin) {
        return apiRequest("POST", "/api/contractor-invoices/from-proposal", {
          contractId: contract.id,
          dueDate: dueDate || undefined,
          notes: notes || undefined,
          templateId: templateId || undefined,
        });
      } else {
        return apiRequest("POST", "/api/contractor-invoices", {
          contractId: contract.id,
          title: invoiceTitle,
          amount,
          invoiceDate,
          dueDate: dueDate || undefined,
          notes: notes || undefined,
          companyId: contract.companyId,
          templateId: templateId || undefined,
        });
      }
    },
    onSuccess: () => onSuccess(),
    onError: (e: any) => toast({ title: e?.message || "Failed to create invoice", variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={v => !v && onClose()}>
      <DialogContent className="max-w-md" data-testid="dialog-create-invoice-from-contract">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Receipt className="h-5 w-5" /> Create Invoice from Contract
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-2">
          {totalValue > 0 && (
            <div className="p-3 bg-blue-50 dark:bg-blue-950/30 rounded-lg text-sm">
              <p className="text-blue-700 dark:text-blue-400 font-medium">Contract value: {fmt(totalValue)}</p>
              <p className="text-xs text-blue-600 dark:text-blue-500 mt-0.5">Invoice amount should not exceed the contract value.</p>
            </div>
          )}
          {exceedsBudget && !overrideMode && (
            <div className="p-3 bg-red-50 dark:bg-red-950/30 rounded-lg border border-red-200 dark:border-red-800">
              <p className="text-sm text-red-700 dark:text-red-400 font-medium flex items-center gap-1.5">
                <AlertTriangle className="h-4 w-4" /> Amount exceeds contract value
              </p>
              <p className="text-xs text-red-600 dark:text-red-500 mt-1">You are requesting {fmt(amountNum)} against an approved value of {fmt(totalValue)}.</p>
              <Button size="sm" variant="outline" className="mt-2 border-red-300 text-red-700 text-xs" onClick={() => setOverrideMode(true)}>
                Request Override
              </Button>
            </div>
          )}
          {overrideMode && (
            <div className="space-y-2 p-3 bg-orange-50 dark:bg-orange-950/30 rounded-lg border border-orange-200 dark:border-orange-800">
              <p className="text-xs font-medium text-orange-700">Override Reason (required)</p>
              <Textarea value={overrideReason} onChange={e => setOverrideReason(e.target.value)} placeholder="Explain why the invoice exceeds the contract value..." rows={2} data-testid="textarea-override-reason" />
              <Button size="sm" variant="ghost" className="text-xs" onClick={() => { setOverrideMode(false); setAmount(String(totalValue)); }}>
                Reset to contract value
              </Button>
            </div>
          )}
          <div className="space-y-1.5">
            <Label>Invoice Title</Label>
            <Input value={invoiceTitle} onChange={e => setInvoiceTitle(e.target.value)} data-testid="input-invoice-title" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Amount ($)</Label>
              <Input type="number" value={amount} onChange={e => setAmount(e.target.value)} data-testid="input-invoice-amount" />
            </div>
            <div className="space-y-1.5">
              <Label>Invoice Date</Label>
              <Input type="date" value={invoiceDate} onChange={e => setInvoiceDate(e.target.value)} data-testid="input-invoice-date" />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>Due Date</Label>
            <Input type="date" value={dueDate} onChange={e => setDueDate(e.target.value)} data-testid="input-invoice-due-date" />
          </div>
          <div className="space-y-1.5">
            <Label>Notes</Label>
            <Textarea value={notes} onChange={e => setNotes(e.target.value)} rows={2} placeholder="Any notes for this invoice..." data-testid="textarea-invoice-notes" />
          </div>
          {invoiceTemplates.length > 0 && (
            <div className="space-y-1.5">
              <Label>Invoice Template &amp; Style</Label>
              <Select value={templateId} onValueChange={setTemplateId}>
                <SelectTrigger data-testid="select-invoice-template"><SelectValue placeholder="Choose template..." /></SelectTrigger>
                <SelectContent>
                  {invoiceTemplates.map(t => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.name}{t.layout_variant || t.layoutVariant ? ` — ${t.layout_variant || t.layoutVariant}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">Controls the PDF layout. Your saved branding (logo, colors, footer) is applied automatically.</p>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            onClick={() => mutation.mutate()}
            disabled={mutation.isPending || !amount || parseFloat(amount) <= 0 || (exceedsBudget && overrideMode && !overrideReason.trim()) || (exceedsBudget && !overrideMode)}
            data-testid="btn-confirm-create-invoice"
          >
            {mutation.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <FilePlus className="h-4 w-4 mr-1" />}
            Create Invoice
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Contracts Section ────────────────────────────────────────────────────────

function ContractsSection({ isAdmin, currentUserRole, reminderEntityIds = new Set(), initialSelectedId, initialStatusFilter, expiryWarningDays = 30, onCreateProposal }: { isAdmin: boolean; currentUserRole?: string | null; reminderEntityIds?: Set<string | null | undefined>; initialSelectedId?: string | null; initialStatusFilter?: string | null; expiryWarningDays?: number; onCreateProposal?: () => void }) {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState(initialStatusFilter || "all");
  const [selectedContract, setSelectedContract] = useState<Contract | null>(null);
  const [showCompleted, setShowCompleted] = useState(false);

  useEffect(() => {
    if (initialStatusFilter) setStatusFilter(initialStatusFilter);
  }, [initialStatusFilter]);

  const { data: rawContracts = [], isLoading, refetch } = useQuery<any[]>({
    queryKey: ["/api/contractor-contracts", showCompleted],
    queryFn: async () => {
      const qs = showCompleted ? "?showCompleted=true" : "";
      const r = await fetch(`/api/contractor-contracts${qs}`, { credentials: "include" });
      return r.ok ? r.json() : [];
    },
  });

  const contracts: Contract[] = rawContracts.map(c => snakeToCamel(c) as Contract);

  useEffect(() => {
    if (initialSelectedId && contracts.length > 0 && !selectedContract) {
      const found = contracts.find(c => c.id === initialSelectedId);
      if (found) setSelectedContract(found);
    }
  }, [initialSelectedId, contracts]);

  const now = Date.now();
  const reminders = contracts.filter(c => {
    const daysLeft = c.endDate ? Math.round((new Date(c.endDate).getTime() - now) / 86400000) : null;
    const expiring = daysLeft !== null && daysLeft >= 0 && daysLeft <= 30 && ["active"].includes(c.status);
    const awaitingSig = ["sent","partially_signed"].includes(c.status);
    return expiring || awaitingSig;
  });

  const filtered = contracts.filter(c => {
    const matchSearch = !search || c.title?.toLowerCase().includes(search.toLowerCase()) || c.contractNumber?.toLowerCase().includes(search.toLowerCase()) || (c.contractorName as any)?.toLowerCase().includes(search.toLowerCase());
    let matchStatus: boolean;
    if (statusFilter === "all") {
      matchStatus = true;
    } else if (statusFilter === "expiring") {
      const daysLeft = c.endDate ? Math.round((new Date(c.endDate).getTime() - now) / 86400000) : null;
      matchStatus = daysLeft !== null && daysLeft >= 0 && daysLeft <= expiryWarningDays
        && ["active", "fully_signed", "expiring_soon"].includes(c.status);
    } else {
      matchStatus = c.status === statusFilter;
    }
    const matchCompleted = showCompleted || statusFilter !== "all" || !["fully_signed", "completed", "terminated", "void"].includes(c.status);
    return matchSearch && matchStatus && matchCompleted;
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold">Contracts</h2>
          <p className="text-sm text-muted-foreground">Active and historical contracts</p>
        </div>
      </div>

      {/* Reminder banners */}
      {reminders.length > 0 && (
        <div className="space-y-2">
          {reminders.map(c => {
            const daysLeft = c.endDate ? Math.round((new Date(c.endDate).getTime() - now) / 86400000) : null;
            const isExpiring = daysLeft !== null && daysLeft >= 0 && daysLeft <= 30;
            return (
              <button
                key={c.id}
                className="w-full text-left p-3 rounded-lg border flex items-center gap-3 hover:bg-muted/30 transition-colors"
                style={{ borderColor: isExpiring ? "#f97316" : "#f59e0b", background: isExpiring ? "rgb(255,247,237)" : "rgb(255,251,235)" }}
                onClick={() => setSelectedContract(c)}
                data-testid={`banner-contract-${c.id}`}
              >
                {isExpiring
                  ? <AlertTriangle className="h-4 w-4 text-orange-600 shrink-0" />
                  : <Clock className="h-4 w-4 text-amber-600 shrink-0" />
                }
                <span className="text-sm text-foreground">
                  <strong>{c.title}</strong> —{" "}
                  {isExpiring ? `expires in ${daysLeft} day${daysLeft !== 1 ? "s" : ""}` : "awaiting signature"}
                </span>
                <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0 ml-auto" />
              </button>
            );
          })}
        </div>
      )}

      <div className="flex items-center gap-2 flex-wrap">
        <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search contracts..." className="h-8 max-w-xs" data-testid="input-contract-search" />
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="h-8 w-40" data-testid="select-contract-status"><SelectValue placeholder="All Status" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            <SelectItem value="expiring">Expiring Soon ({expiryWarningDays}d)</SelectItem>
            {Object.entries(CONTRACT_STATUS_CONFIG).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button variant={showCompleted ? "secondary" : "ghost"} size="sm" className="h-8 gap-1.5 text-xs shrink-0"
          onClick={() => setShowCompleted(v => !v)} data-testid="btn-toggle-contract-completed">
          <CheckSquare className="h-3.5 w-3.5" />
          {showCompleted ? "Hide Completed" : "Show Completed"}
        </Button>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground border border-dashed rounded-lg">
          <FileSignature className="h-10 w-10 mx-auto mb-3 opacity-30" />
          <p className="font-medium">{contracts.length === 0 ? "No contracts yet" : "No contracts match your filter"}</p>
          <p className="text-xs mt-1">{contracts.length === 0 ? "A contract is created automatically when a proposal is approved." : "Try adjusting your search or filter."}</p>
          {isAdmin && contracts.length === 0 && onCreateProposal && (
            <Button variant="outline" size="sm" className="mt-3" onClick={onCreateProposal} data-testid="btn-admin-contract-proposal">
              <Plus className="h-4 w-4 mr-1" /> Create Proposal (converts to contract)
            </Button>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map(c => {
            const totalVal = c.totalValue || (c as any).total_value;
            const daysLeft = c.endDate ? Math.round((new Date(c.endDate).getTime() - now) / 86400000) : null;
            const isExpiring = daysLeft !== null && daysLeft >= 0 && daysLeft <= 30 && ["active"].includes(c.status);
            return (
              <button
                key={c.id}
                className="w-full text-left border rounded-lg p-4 hover:bg-muted/30 transition-colors"
                onClick={() => setSelectedContract(c)}
                data-testid={`row-contract-${c.id}`}
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="font-medium text-sm">{c.title || c.contractNumber || "Contract"}</p>
                      <ContractBadge status={c.status} />
                      {isExpiring && <span className="text-xs bg-orange-100 text-orange-700 rounded px-1.5 py-0.5">Exp. {daysLeft}d</span>}
                      {reminderEntityIds.has(c.id) && (
                        <span className="inline-flex items-center gap-1 text-xs bg-amber-100 text-amber-700 dark:bg-amber-950/30 dark:text-amber-400 rounded px-1.5 py-0.5" data-testid={`badge-reminder-contract-${c.id}`}>
                          <Clock className="h-3 w-3" /> Reminder
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-3 mt-1 text-xs text-muted-foreground flex-wrap">
                      {c.contractNumber && <span className="font-mono">{c.contractNumber}</span>}
                      {(c as any).contractorName && <><span>·</span><span>{(c as any).contractorName}</span></>}
                      {c.startDate && <><span>·</span><span>Start {fmtDate(c.startDate)}</span></>}
                      {c.endDate && <><span>·</span><span>End {fmtDate(c.endDate)}</span></>}
                      {totalVal && <><span>·</span><span className="font-semibold text-foreground">{fmt(totalVal)}</span></>}
                    </div>
                    <WorkflowNote workflow={(c as any).workflow} viewer={isAdmin ? "administrator" : "contractor"} showContractLink={false} />
                  </div>
                  <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0 mt-1" />
                </div>
              </button>
            );
          })}
        </div>
      )}

      {selectedContract && (
        <ContractDetailPanel
          contract={selectedContract}
          onClose={() => setSelectedContract(null)}
          isAdmin={isAdmin}
          currentUserRole={currentUserRole}
          onRefresh={() => { refetch(); setSelectedContract(null); }}
        />
      )}
    </div>
  );
}

// ─── Payments Section ─────────────────────────────────────────────────────────

function PaymentsSection({ invoices }: { invoices: Invoice[] }) {
  const [statusFilter, setStatusFilter] = useState("all");
  const [dateRange, setDateRange] = useState("all");

  const now = new Date();
  const filterDate = dateRange === "30d" ? new Date(now.getTime() - 30 * 86400000)
    : dateRange === "90d" ? new Date(now.getTime() - 90 * 86400000)
    : dateRange === "ytd" ? new Date(now.getFullYear(), 0, 1)
    : null;

  const filtered = invoices.filter(i => {
    const matchStatus = statusFilter === "all" || i.status === statusFilter;
    const matchDate = !filterDate || !i.createdAt || new Date(i.createdAt) >= filterDate;
    return matchStatus && matchDate;
  });

  const paidInvoices = filtered.filter(i => ["paid", "partially_paid"].includes(i.status));
  const outstandingInvoices = filtered.filter(i => !["paid", "void", "cancelled", "closed"].includes(i.status));
  const overdueInvoices = filtered.filter(i => i.status === "overdue");
  const totalPaid = paidInvoices.reduce((s, i) => s + parseFloat(i.amountPaid ?? "0"), 0);
  const totalOutstanding = outstandingInvoices.reduce((s, i) => s + parseFloat(i.balanceDue ?? i.amount ?? "0"), 0);
  const totalOverdue = overdueInvoices.reduce((s, i) => s + parseFloat(i.balanceDue ?? i.amount ?? "0"), 0);

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">Payments & Remittance</h2>
        <p className="text-sm text-muted-foreground">Track incoming and outgoing payments</p>
      </div>

      {/* Filters */}
      <div className="flex items-center gap-2 flex-wrap">
        <Select value={dateRange} onValueChange={setDateRange}>
          <SelectTrigger className="h-8 w-36" data-testid="select-payment-date"><SelectValue placeholder="All Time" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Time</SelectItem>
            <SelectItem value="30d">Last 30 Days</SelectItem>
            <SelectItem value="90d">Last 90 Days</SelectItem>
            <SelectItem value="ytd">Year to Date</SelectItem>
          </SelectContent>
        </Select>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="h-8 w-44" data-testid="select-payment-status"><SelectValue placeholder="All Status" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            <SelectItem value="submitted">Submitted</SelectItem>
            <SelectItem value="under_review">Under Review</SelectItem>
            <SelectItem value="approved">Approved</SelectItem>
            <SelectItem value="partially_paid">Partially Paid</SelectItem>
            <SelectItem value="paid">Paid</SelectItem>
            <SelectItem value="overdue">Overdue</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-3 gap-3">
        <Card>
          <CardContent className="p-4">
            <p className="text-xl font-bold text-green-600">{fmt(totalPaid)}</p>
            <p className="text-xs text-muted-foreground mt-0.5">Received</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xl font-bold text-orange-600">{fmt(totalOutstanding)}</p>
            <p className="text-xs text-muted-foreground mt-0.5">Outstanding</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xl font-bold text-red-600">{fmt(totalOverdue)}</p>
            <p className="text-xs text-muted-foreground mt-0.5">Overdue</p>
          </CardContent>
        </Card>
      </div>

      {/* Invoice list grouped by status */}
      {filtered.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground border border-dashed rounded-lg">
          <CreditCard className="h-10 w-10 mx-auto mb-3 opacity-30" />
          <p className="font-medium">No payments match your filter</p>
          <p className="text-xs mt-1">Try changing the date range or status filter</p>
        </div>
      ) : (
        <div className="space-y-2">
          <h3 className="text-sm font-medium text-muted-foreground">Invoice Breakdown ({filtered.length})</h3>
          {filtered.map(inv => {
            const balance = parseFloat(inv.balanceDue ?? inv.amount ?? "0");
            const paid = parseFloat(inv.amountPaid ?? "0");
            return (
              <div key={inv.id} className="border rounded-lg p-3" data-testid={`row-payment-inv-${inv.id}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="text-sm font-medium truncate">{inv.title || inv.invoiceNumber || "Invoice"}</p>
                      <InvoiceBadge status={inv.status} />
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {inv.invoiceNumber && <span>{inv.invoiceNumber} · </span>}
                      {inv.invoiceDate && <span>{fmtDate(inv.invoiceDate)}</span>}
                      {inv.dueDate && <span> · Due {fmtDate(inv.dueDate)}</span>}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-sm font-semibold">{fmt(inv.amount)}</p>
                    {paid > 0 && <p className="text-xs text-green-600">Paid: {fmt(paid)}</p>}
                    {balance > 0 && paid > 0 && <p className="text-xs text-orange-600">Bal: {fmt(balance)}</p>}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ─── Documents Section ─────────────────────────────────────────────────────────

const DOC_TYPE_ICONS: Record<string, React.FC<{className?: string}>> = {
  proposal: FileText, contract: FileSignature, invoice: Receipt,
  payment: CreditCard, dam: FolderOpen,
};

const IMMUTABLE_STATUSES: Record<string, string[]> = {
  proposal: ["approved", "converted_to_contract"],
  contract: ["fully_signed", "active", "completed"],
  invoice: ["paid", "closed"],
};

function isImmutable(type: string, status: string) {
  return (IMMUTABLE_STATUSES[type] || []).includes(status);
}

function VersionHistoryDrawer({ open, onClose, entityType, entityId, entityTitle }: {
  open: boolean; onClose: () => void; entityType: string; entityId: string; entityTitle: string;
}) {
  const { data: versions = [], isLoading } = useQuery<any[]>({
    queryKey: ["/api/contractor-documents", entityType, entityId, "archived-versions"],
    enabled: open && !!entityId,
    queryFn: async () => {
      const r = await fetch(`/api/contractor-documents/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}/archived-versions`, { credentials: "include" });
      return r.ok ? r.json() : [];
    },
  });

  return (
    <Sheet open={open} onOpenChange={v => !v && onClose()}>
      <SheetContent className="!w-screen !max-w-none sm:!max-w-lg">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <History className="h-4 w-4" /> Version History
          </SheetTitle>
          <p className="text-xs text-muted-foreground truncate">{entityTitle}</p>
        </SheetHeader>
        <ScrollArea className="h-[calc(100vh-120px)] mt-4">
          {isLoading ? (
            <div className="flex items-center justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          ) : versions.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">
              <History className="h-8 w-8 mx-auto mb-2 opacity-30" />
              <p className="text-sm">No version history yet</p>
              <p className="text-xs mt-1">Versions are created on each status change</p>
            </div>
          ) : (
            <div className="space-y-3 pr-2">
              {versions.map((v: any, i: number) => (
                <div key={`${v.source || "version"}-${v.id || i}`} className={cn("border rounded-lg p-3", v.current ? "border-primary/40 bg-primary/5" : "bg-muted/10")} data-testid={`row-archived-version-${v.id || i}`}>
                  <div className="flex items-start justify-between gap-3 mb-2">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold truncate">{v.title || entityTitle}</p>
                      <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                        <span className="text-xs bg-muted rounded px-1.5 py-0.5">{v.versionNumber ? `Version ${v.versionNumber}` : fmtDate(v.createdAt)}</span>
                        {v.current ? <span className="text-xs bg-primary text-primary-foreground rounded px-1.5 py-0.5">Current</span> : <span className="text-xs bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 rounded px-1.5 py-0.5">Archived</span>}
                        <span className="text-xs bg-slate-100 text-slate-700 dark:bg-slate-900 dark:text-slate-300 rounded px-1.5 py-0.5">Read-only</span>
                      </div>
                    </div>
                    <Badge variant="outline" className="capitalize shrink-0">{String(v.status || "unknown").replace(/_/g, " ")}</Badge>
                  </div>
                  <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span>Created: {fmtDate(v.createdAt || v.created_at)}</span>
                    <span>Archived: {v.archivedAt || v.archived_at ? fmtDate(v.archivedAt || v.archived_at) : "—"}</span>
                    <span>Signed/completed: {v.signedAt || v.completedAt ? fmtDate(v.signedAt || v.completedAt) : "—"}</span>
                    <span>Reason: {v.archiveReason || v.reason || v.change_notes || "—"}</span>
                  </div>
                  {(v.proposalId || v.contractId || v.invoiceId) && (
                    <div className="flex items-center gap-1.5 mt-2 flex-wrap text-[10px]">
                      {v.proposalId && <span className="bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 rounded-full px-2 py-0.5">Proposal {String(v.proposalId).slice(0, 8)}</span>}
                      {v.contractId && <span className="bg-purple-50 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800 text-purple-700 dark:text-purple-300 rounded-full px-2 py-0.5">Contract {String(v.contractId).slice(0, 8)}</span>}
                      {v.invoiceId && <span className="bg-green-50 dark:bg-green-950/30 border border-green-200 dark:border-green-800 text-green-700 dark:text-green-300 rounded-full px-2 py-0.5">Invoice {String(v.invoiceId).slice(0, 8)}</span>}
                    </div>
                  )}
                  <div className="flex items-center gap-2 mt-3">
                    <Button size="sm" variant="outline" className="h-7 text-xs" disabled={!v.viewUrl} onClick={() => v.viewUrl && window.open(v.viewUrl, "_blank")} data-testid={`btn-view-archived-version-${v.id || i}`}><ExternalLink className="h-3 w-3 mr-1" /> View</Button>
                    <Button size="sm" variant="outline" className="h-7 text-xs" disabled={!v.downloadUrl} onClick={() => v.downloadUrl && window.open(v.downloadUrl, "_blank")} data-testid={`btn-download-archived-version-${v.id || i}`}><Download className="h-3 w-3 mr-1" /> Download PDF</Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
}

function SignatureStatusBadge({ status }: { status: string }) {
  const normalized = (status || "draft").toLowerCase();
  const variant =
    normalized === "completed" || normalized === "signed" ? "default" :
    normalized === "rejected" || normalized === "voided" ? "destructive" :
    normalized === "sent" || normalized === "viewed" ? "secondary" : "outline";
  return <Badge variant={variant as any} className="capitalize">{normalized}</Badge>;
}

function SignaturesSection() {
  const { toast } = useToast();
  const { data: docs = [], isLoading } = useQuery<SigningDocument[]>({
    queryKey: ["/api/signing-documents"],
    queryFn: async () => {
      const r = await fetch("/api/signing-documents", { credentials: "include", cache: "no-store" });
      if (!r.ok) throw new Error("Failed to load signing documents");
      return r.json();
    },
  });

  const resendMutation = useMutation({
    mutationFn: async (id: string) => apiRequest("POST", `/api/signing-documents/${id}/resend`, {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/signing-documents"] });
      toast({ title: "Signature request resent" });
    },
    onError: (error: any) => toast({ title: "Could not resend", description: error?.message || "Try again later", variant: "destructive" }),
  });

  const voidMutation = useMutation({
    mutationFn: async (id: string) => apiRequest("POST", `/api/signing-documents/${id}/void`, { reason: "Cancelled from Contractor Hub" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/signing-documents"] });
      toast({ title: "Signature request voided" });
    },
    onError: (error: any) => toast({ title: "Could not void", description: error?.message || "Try again later", variant: "destructive" }),
  });

  if (isLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <FileCheck className="h-4 w-4" /> Documents & Signatures
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            Documenso-backed agreement, approval, onboarding, invoice signoff, change order, SOW, and compliance acknowledgment tracking.
          </p>
        </CardHeader>
        <CardContent>
          <div className="rounded-md border overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Document Name</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Related Entity</TableHead>
                  <TableHead>Recipient</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Sent Date</TableHead>
                  <TableHead>Signed Date</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {docs.map(doc => (
                  <TableRow key={doc.id}>
                    <TableCell className="font-medium min-w-[180px]">{doc.documentName}</TableCell>
                    <TableCell className="capitalize">{doc.type?.replace(/_/g, " ")}</TableCell>
                    <TableCell>{doc.relatedEntity || "Document"}</TableCell>
                    <TableCell>
                      <div>
                        <p className="text-sm">{doc.recipient || "Recipient"}</p>
                        {doc.recipientEmail && <p className="text-xs text-muted-foreground">{doc.recipientEmail}</p>}
                      </div>
                    </TableCell>
                    <TableCell><SignatureStatusBadge status={doc.status} /></TableCell>
                    <TableCell>{fmtDate(doc.sentDate)}</TableCell>
                    <TableCell>{fmtDate(doc.signedDate)}</TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        {doc.signingUrl && (
                          <Button size="sm" variant="ghost" onClick={() => window.open(doc.signingUrl, "_blank")} data-testid={`btn-view-signing-${doc.id}`} title="View">
                            <Eye className="h-4 w-4" />
                          </Button>
                        )}
                        <Button size="sm" variant="ghost" onClick={() => resendMutation.mutate(doc.id)} disabled={resendMutation.isPending || ["completed", "voided", "rejected"].includes(doc.status)} data-testid={`btn-resend-signing-${doc.id}`} title="Resend">
                          <RefreshCw className="h-4 w-4" />
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => window.open(`/api/signing-documents/${doc.id}/download-signed`, "_blank")} disabled={doc.status !== "completed"} data-testid={`btn-download-signed-${doc.id}`} title="Download Signed PDF">
                          <Download className="h-4 w-4" />
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => window.open(`/api/signing-documents/${doc.id}/audit-trail`, "_blank")} data-testid={`btn-download-audit-${doc.id}`} title="Download Audit Trail">
                          <ShieldCheck className="h-4 w-4" />
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => voidMutation.mutate(doc.id)} disabled={voidMutation.isPending || ["completed", "voided"].includes(doc.status)} data-testid={`btn-void-signing-${doc.id}`} title="Void/Cancel">
                          <Ban className="h-4 w-4" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
                {docs.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={8} className="text-center py-8 text-muted-foreground">
                      No Documenso signing requests yet.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function DocumentsSection() {
  const { toast } = useToast();
  const [folder, setFolder] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [showDateFilter, setShowDateFilter] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [versionDrawer, setVersionDrawer] = useState<{type: string; id: string; title: string} | null>(null);
  const [archiveConfirm, setArchiveConfirm] = useState<{id: string; type: string; title: string} | null>(null);

  const { data: proposals = [] } = useQuery<Proposal[]>({
    queryKey: ["/api/contractor-proposals", showArchived],
    queryFn: async () => { const r = await fetch(`/api/contractor-proposals${showArchived ? "?showArchived=true" : ""}`, { credentials: "include" }); return r.ok ? r.json() : []; },
    select: (d: any) => snakeToCamel(d),
  });
  const { data: contracts = [] } = useQuery<Contract[]>({
    queryKey: ["/api/contractor-contracts", showArchived],
    queryFn: async () => { const r = await fetch(`/api/contractor-contracts${showArchived ? "?showArchived=true" : ""}`, { credentials: "include" }); return r.ok ? r.json() : []; },
    select: (d: any) => snakeToCamel(d),
  });
  const { data: invoices = [] } = useQuery<Invoice[]>({
    queryKey: ["/api/contractor-invoices", showArchived],
    queryFn: async () => { const r = await fetch(`/api/contractor-invoices${showArchived ? "?showArchived=true&showVoided=true" : ""}`, { credentials: "include" }); return r.ok ? r.json() : []; },
    select: (d: any) => snakeToCamel(d),
  });
  const { data: payments = [] } = useQuery<Payment[]>({
    queryKey: ["/api/contractor-payments"],
    queryFn: async () => { const r = await fetch("/api/contractor-payments", { credentials: "include" }); return r.ok ? r.json() : []; },
    select: (d: any) => snakeToCamel(d),
  });
  const { data: smtpCfg } = useQuery<{host?: string} | null>({
    queryKey: ["/api/admin/smtp-config"],
    queryFn: async () => { const r = await fetch("/api/admin/smtp-config", { credentials: "include" }); return r.ok ? r.json() : null; },
  });
  const emailProviderConfigured = !!(smtpCfg?.host);

  const { data: damDocs = [] } = useQuery<any[]>({
    queryKey: ["/api/dam-documents", "contractor-pdfs"],
    queryFn: async () => { const r = await fetch("/api/dam-documents", { credentials: "include" }); return r.ok ? r.json() : []; },
    select: (rows: any[]) => rows
      .filter(d =>
        ["proposal","invoice","contract","contractor_contract"].includes(d.linked_entity_type || "") &&
        d.mime_type === "application/pdf"
      )
      .map(snakeToCamel),
  });
  const { data: workerDocs = [] } = useQuery<any[]>({
    queryKey: ["/api/worker-documents"],
    queryFn: async () => { const r = await fetch("/api/worker-documents", { credentials: "include" }); return r.ok ? r.json() : []; },
    select: (d: any) => snakeToCamel(d),
  });

  const [contractorFilter, setContractorFilter] = useState("all");
  const [costCenterFilter, setCostCenterFilter] = useState("all");
  const [jobFilter, setJobFilter] = useState("all");
  const [companyFilter, setCompanyFilter] = useState("all");
  const [emailSending, setEmailSending] = useState<string | null>(null);
  const [expandedAudit, setExpandedAudit] = useState<string | null>(null);
  const { data: docSectionUser } = useQuery<any>({ queryKey: ["/api/auth/me"] });
  const canArchive = docSectionUser?.role === "admin" || docSectionUser?.role === "owner" || docSectionUser?.role === "manager" ||
    (docSectionUser?.role || "").startsWith("tenant_") || (docSectionUser?.role || "").startsWith("platform_");

  type DocRow = {
    id: string; type: string; title: string; status: string; date: string;
    amount?: string; immutable: boolean; hasVersions: boolean;
    contractorId?: string; contractorName?: string; costCenter?: string; workType?: string;
    companyId?: string; companyName?: string; versionNum?: number;
    fileUrl?: string; documentType?: string;
    signers?: Array<{name?: string; email?: string; signedAt?: string; role?: string}>;
    proposalId?: string | null; contractId?: string | null; invoiceId?: string | null;
    archivedDocumentId?: string | null;
  };

  const allDocs: DocRow[] = [
    ...proposals.map(p => ({
      id: p.id, type: "proposal", title: p.title || p.proposalNumber || "Proposal",
      status: p.status, date: p.createdAt, amount: p.amount,
      immutable: isImmutable("proposal", p.status), hasVersions: true,
      contractorId: p.contractorId,
      contractorName: (p as any).contractorName,
      costCenter: (p as any).costCenter,
      workType: (p as any).workType || (p as any).work_type,
      companyId: p.companyId,
      companyName: (p as any).companyName,
      versionNum: (p as any).version || (p as any).versionNumber || 1,
      proposalId: p.id,
      contractId: (p as any).convertedToContractId || null,
      invoiceId: null,
      archivedDocumentId: (p as any).archivedDocumentId || null,
    })),
    ...contracts.map(c => ({
      id: c.id, type: "contract", title: c.title || c.contractNumber || "Contract",
      status: c.status, date: c.createdAt, amount: c.totalValue || c.value,
      immutable: isImmutable("contract", c.status), hasVersions: true,
      contractorId: c.contractorId, contractorName: c.contractorName,
      companyId: (c as any).companyId,
      companyName: (c as any).companyName,
      versionNum: (c as any).version || (c as any).versionNumber || 1,
      signers: c.signers?.map(s => ({
        name: (s as any).signerName || (s as any).name,
        email: (s as any).signerEmail || (s as any).email,
        signedAt: (s as any).signedAt || (s as any).signed_at,
        role: (s as any).role,
      })),
      proposalId: (c as any).proposalId || null,
      contractId: c.id,
      invoiceId: null,
      archivedDocumentId: (c as any).archivedDocumentId || null,
    })),
    ...invoices.map(i => ({
      id: i.id, type: "invoice", title: i.title || `Invoice #${i.invoiceNumber || i.id.slice(0,8)}`,
      status: i.status, date: i.createdAt, amount: i.amount,
      immutable: isImmutable("invoice", i.status), hasVersions: true,
      contractorId: i.contractorId,
      companyId: (i as any).companyId,
      companyName: (i as any).companyName,
      proposalId: (i as any).proposalId || null,
      contractId: (i as any).contractId || null,
      invoiceId: i.id,
      archivedDocumentId: (i as any).archivedDocumentId || null,
    })),
    ...payments.map(p => ({
      id: p.id, type: "payment", title: `Payment — ${fmtDate(p.paidAt)}`,
      status: p.status || "completed", date: p.paidAt, amount: p.amount,
      immutable: true, hasVersions: false, contractorId: undefined,
    })),
    ...workerDocs.map((d: any) => ({
      id: String(d.id), type: "file",
      title: d.name || d.documentType || "Document",
      status: "on_file", date: d.createdAt || new Date().toISOString(),
      immutable: true, hasVersions: true,
      fileUrl: d.fileUrl || d.file_url,
      documentType: d.documentType || d.document_type,
    })),
  ].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  const contractorOptions = Array.from(new Set(allDocs.map(d => d.contractorId).filter(Boolean))).map(id => ({
    id: id!, name: allDocs.find(d => d.contractorId === id)?.contractorName || id!.slice(0, 8),
  }));
  const costCenterOptions = Array.from(new Set(allDocs.map(d => d.costCenter).filter(Boolean)));
  const jobOptions = Array.from(new Set(allDocs.map(d => d.workType).filter(Boolean)));
  const companyOptions = Array.from(new Set(allDocs.map(d => d.companyId).filter(Boolean))).map(id => ({
    id: id!, name: allDocs.find(d => d.companyId === id)?.companyName || id!.slice(0, 8),
  }));

  const filtered = allDocs.filter(d => {
    // Folder filter (high-level tabs)
    if (folder === "proposals" && d.type !== "proposal") return false;
    if (folder === "contracts" && d.type !== "contract") return false;
    if (folder === "invoices" && d.type !== "invoice") return false;
    if (folder === "agreements" && d.type !== "file") return false;
    if (folder === "archived" && !d.immutable) return false;
    // Secondary filters
    if (typeFilter !== "all" && d.type !== typeFilter) return false;
    if (statusFilter !== "all" && d.status !== statusFilter) return false;
    if (contractorFilter !== "all" && d.contractorId !== contractorFilter) return false;
    if (costCenterFilter !== "all" && d.costCenter !== costCenterFilter) return false;
    if (jobFilter !== "all" && d.workType !== jobFilter) return false;
    if (companyFilter !== "all" && d.companyId !== companyFilter) return false;
    if (search) {
      const q = search.toLowerCase();
      const matchFields = [d.title, d.contractorName, d.companyName, d.costCenter, d.workType, d.status, d.type].filter(Boolean).map(f => f!.toLowerCase());
      if (!matchFields.some(f => f.includes(q))) return false;
    }
    if (dateFrom && new Date(d.date) < new Date(dateFrom)) return false;
    if (dateTo && new Date(d.date) > new Date(dateTo + "T23:59:59")) return false;
    return true;
  });

  async function handleEmailDoc(doc: DocRow) {
    setEmailSending(doc.id);
    try {
      const endpoint = doc.type === "invoice"
        ? `/api/contractor-invoices/${doc.id}/send-reminder`
        : doc.type === "proposal"
        ? `/api/contractor-proposals/${doc.id}/send`
        : doc.type === "contract"
        ? `/api/contractor-contracts/${doc.id}/send`
        : null;
      if (!endpoint) { toast({ title: "Email not available for this document type" }); return; }
      const r = await fetch(endpoint, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
      if (!r.ok) { const e = await r.json(); throw new Error(e.message); }
      toast({ title: "Document sent via email" });
    } catch (e: any) {
      toast({ title: e?.message || "Email send failed", variant: "destructive" });
    } finally {
      setEmailSending(null);
    }
  }

  const DOC_DOWNLOAD_ENDPOINTS: Record<string, string> = {
    contract: "/api/contractor-contracts",
    invoice: "/api/contractor-invoices",
    proposal: "/api/contractor-proposals",
    payment: "/api/contractor-payments",
  };

  async function handleDownload(doc: DocRow) {
    try {
      // Worker-uploaded files (W-9, agreements, etc.) — served directly from /uploads/
      if (doc.type === "file" && doc.fileUrl) {
        const a = document.createElement("a");
        a.href = doc.fileUrl;
        a.download = doc.title.replace(/[^a-z0-9.\-_]/gi, "_");
        a.target = "_blank";
        a.click();
        return;
      }
      const base = DOC_DOWNLOAD_ENDPOINTS[doc.type];
      if (!base) { toast({ title: "Download not available for this document type" }); return; }
      const r = await fetch(`${base}/${doc.id}/download`, { credentials: "include" });
      if (!r.ok) { toast({ title: "Download failed", variant: "destructive" }); return; }
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `paylink-${doc.type}-${doc.id.slice(0,8)}.json`; a.click();
      URL.revokeObjectURL(url);
    } catch { toast({ title: "Download failed", variant: "destructive" }); }
  }

  const archiveMutation = useMutation({
    mutationFn: async (doc: {id: string; type: string}) => {
      const base = doc.type === "contract"
        ? `/api/contractor-contracts/${doc.id}/archive`
        : doc.type === "proposal"
        ? `/api/contractor-proposals/${doc.id}/archive`
        : doc.type === "invoice"
        ? `/api/contractor-invoices/${doc.id}/archive`
        : null;
      if (!base) throw new Error("Archive not available for this document type");
      const r = await fetch(base, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" } });
      if (!r.ok) {
        const data = await r.json().catch(() => ({}));
        throw new Error(data.message || "Archive failed");
      }
      return r.json();
    },
    onSuccess: () => {
      toast({ title: "Document archived" });
      setArchiveConfirm(null);
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals"] });
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-contracts"] });
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-invoices"] });
    },
    onError: (e: any) => toast({ title: e?.message || "Archive failed", variant: "destructive" }),
  });

  const statusOptions = Array.from(new Set(allDocs.map(d => d.status))).sort();
  const DOC_TYPES = ["all", "proposal", "contract", "invoice", "payment", "file"] as const;

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">Documents</h2>
        <p className="text-sm text-muted-foreground">{allDocs.length} total artifacts · {filtered.length} showing</p>
      </div>

      {/* Folder tabs */}
      <div className="flex gap-1 flex-wrap border-b pb-2">
        {[
          { key: "all", label: "All", count: allDocs.length },
          { key: "proposals", label: "Proposals", count: allDocs.filter(d => d.type === "proposal").length },
          { key: "contracts", label: "Contracts", count: allDocs.filter(d => d.type === "contract").length },
          { key: "invoices", label: "Invoices", count: allDocs.filter(d => d.type === "invoice").length },
          { key: "agreements", label: "Agreements", count: allDocs.filter(d => d.type === "file").length },
          { key: "archived", label: "Archived", count: allDocs.filter(d => d.immutable).length },
        ].map(f => (
          <Button key={f.key} size="sm" variant={folder === f.key ? "default" : "ghost"} className="h-8 text-xs gap-1.5"
            onClick={() => setFolder(f.key)} data-testid={`btn-folder-${f.key}`}>
            {f.key === "proposals" && <FileText className="h-3 w-3" />}
            {f.key === "contracts" && <FileSignature className="h-3 w-3" />}
            {f.key === "invoices" && <Receipt className="h-3 w-3" />}
            {f.key === "agreements" && <Shield className="h-3 w-3" />}
            {f.key === "archived" && <Archive className="h-3 w-3" />}
            {f.label}
            {f.count > 0 && <span className="text-muted-foreground ml-0.5">({f.count})</span>}
          </Button>
        ))}
      </div>

      {/* Filters */}
      <div className="space-y-2">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative flex-1 min-w-[160px] max-w-xs">
            <Search className="absolute left-2.5 top-2 h-4 w-4 text-muted-foreground" />
            <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search documents..." className="h-8 pl-8" data-testid="input-search-docs" />
          </div>
          <div className="flex gap-1 flex-wrap">
            {DOC_TYPES.map(t => (
              <Button key={t} size="sm" variant={typeFilter === t ? "default" : "ghost"} className="h-8 text-xs"
                onClick={() => setTypeFilter(t)} data-testid={`btn-filter-type-${t}`}>
                {t === "all" ? "All" : t.charAt(0).toUpperCase() + t.slice(1) + "s"}
              </Button>
            ))}
          </div>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="h-8 w-32 text-xs" data-testid="select-doc-status">
              <SelectValue placeholder="All Status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Status</SelectItem>
              {statusOptions.map(s => <SelectItem key={s} value={s}>{s.replace(/_/g, " ")}</SelectItem>)}
            </SelectContent>
          </Select>
          {contractorOptions.length > 0 && (
            <Select value={contractorFilter} onValueChange={setContractorFilter}>
              <SelectTrigger className="h-8 w-36 text-xs" data-testid="select-doc-contractor">
                <SelectValue placeholder="All Contractors" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Contractors</SelectItem>
                {contractorOptions.map(c => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
          {costCenterOptions.length > 0 && (
            <Select value={costCenterFilter} onValueChange={setCostCenterFilter}>
              <SelectTrigger className="h-8 w-36 text-xs" data-testid="select-doc-cost-center">
                <SelectValue placeholder="All Cost Centers" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Cost Centers</SelectItem>
                {costCenterOptions.map(cc => <SelectItem key={cc} value={cc!}>{cc}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
          {jobOptions.length > 0 && (
            <Select value={jobFilter} onValueChange={setJobFilter}>
              <SelectTrigger className="h-8 w-32 text-xs" data-testid="select-doc-job">
                <SelectValue placeholder="All Work Types" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Work Types</SelectItem>
                {jobOptions.map(j => <SelectItem key={j} value={j!}>{j}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
          {companyOptions.length > 1 && (
            <Select value={companyFilter} onValueChange={setCompanyFilter}>
              <SelectTrigger className="h-8 w-36 text-xs" data-testid="select-doc-company">
                <SelectValue placeholder="All Companies" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Companies</SelectItem>
                {companyOptions.map(c => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
          <Button size="sm" variant={showDateFilter ? "secondary" : "ghost"} className="h-8 text-xs" onClick={() => setShowDateFilter(v => !v)} data-testid="btn-toggle-date-filter">
            <Calendar className="h-3 w-3 mr-1" /> Date
          </Button>
          <Button size="sm" variant={showArchived ? "secondary" : "ghost"} className="h-8 text-xs" onClick={() => setShowArchived(v => !v)} data-testid="btn-toggle-archived">
            <Archive className="h-3 w-3 mr-1" /> {showArchived ? "Hide Archived" : "Show Archived"}
          </Button>
        </div>
        {showDateFilter && (
          <div className="flex items-center gap-2 px-1">
            <Label className="text-xs text-muted-foreground shrink-0">From</Label>
            <Input type="date" className="h-7 text-xs w-36" value={dateFrom} onChange={e => setDateFrom(e.target.value)} data-testid="input-date-from" />
            <Label className="text-xs text-muted-foreground shrink-0">To</Label>
            <Input type="date" className="h-7 text-xs w-36" value={dateTo} onChange={e => setDateTo(e.target.value)} data-testid="input-date-to" />
            <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => { setDateFrom(""); setDateTo(""); }} data-testid="btn-clear-dates">
              Clear
            </Button>
          </div>
        )}
      </div>

      {/* Document list */}
      {filtered.length === 0 ? (
        <div className="text-center py-12 border border-dashed rounded-lg text-muted-foreground">
          <FolderOpen className="h-10 w-10 mx-auto mb-3 opacity-30" />
          <p className="font-medium">{allDocs.length === 0 ? "No documents yet" : "No documents match your filter"}</p>
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map(doc => {
            const Icon = DOC_TYPE_ICONS[doc.type] || FileText;
            const statusCfg =
              doc.type === "proposal" ? PROPOSAL_STATUS_CONFIG[doc.status] :
              doc.type === "contract" ? CONTRACT_STATUS_CONFIG[doc.status] :
              INVOICE_STATUS_CONFIG[doc.status];
            return (
              <div key={`${doc.type}-${doc.id}`} className="space-y-0">
              <div className="border rounded-lg p-3 flex items-center gap-3 hover:bg-muted/30 transition-colors group" data-testid={`row-doc-${doc.id}`}>
                <div className={cn("h-9 w-9 rounded-lg flex items-center justify-center shrink-0",
                  doc.type === "proposal" ? "bg-blue-50 dark:bg-blue-950/30" :
                  doc.type === "contract" ? "bg-purple-50 dark:bg-purple-950/30" :
                  doc.type === "payment" ? "bg-teal-50 dark:bg-teal-950/30" :
                  "bg-green-50 dark:bg-green-950/30")}>
                  <Icon className={cn("h-4 w-4",
                    doc.type === "proposal" ? "text-blue-600" :
                    doc.type === "contract" ? "text-purple-600" :
                    doc.type === "payment" ? "text-teal-600" : "text-green-600")} />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="text-sm font-medium truncate">{doc.title}</p>
                    {doc.immutable && (
                      <span className="inline-flex items-center gap-1 text-xs bg-amber-50 dark:bg-amber-950/30 text-amber-700 rounded px-1.5 py-0.5" title="Final — Immutable. Key fields locked to preserve audit integrity.">
                        <Lock className="h-3 w-3" /> Final — Immutable
                      </span>
                    )}
                    {statusCfg && (
                      <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-xs font-medium ${statusCfg.color} ${statusCfg.bg}`}>
                        {statusCfg.label}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 mt-0.5 text-xs text-muted-foreground flex-wrap">
                    <span className="capitalize">{doc.type}</span>
                    {doc.versionNum && doc.versionNum > 0 && (
                      <span className="inline-flex items-center px-1 py-0 rounded bg-muted text-muted-foreground text-[10px] font-mono">v{doc.versionNum}</span>
                    )}
                    <span>·</span>
                    <span>{fmtDate(doc.date)}</span>
                    {doc.amount && <><span>·</span><span className="font-medium text-foreground">{fmt(doc.amount)}</span></>}
                    {doc.companyName && <><span>·</span><span className="text-muted-foreground">{doc.companyName}</span></>}
                    {doc.contractorName && <><span>·</span><span>{doc.contractorName}</span></>}
                    {doc.costCenter && <><span>·</span><span>CC: {doc.costCenter}</span></>}
                    {doc.signers && doc.signers.length > 0 && (
                      <span className="flex items-center gap-1" title={doc.signers.map(s => `${s.name || s.email}${s.signedAt ? " (signed " + fmtDate(s.signedAt) + ")" : " (pending)"}`).join(", ")}>
                        · <CheckCheck className="h-3 w-3 text-green-600" />
                        {doc.signers.filter(s => s.signedAt).length}/{doc.signers.length} signed
                      </span>
                    )}
                  </div>
                  {(doc.proposalId || doc.contractId || doc.archivedDocumentId) && (
                    <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                      {doc.type !== "proposal" && doc.proposalId && (
                        <span className="inline-flex items-center gap-1 text-[10px] bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 rounded-full px-2 py-0.5" data-testid={`chip-chain-proposal-${doc.id}`}>
                          <FileText className="h-2.5 w-2.5" /> Source Proposal
                        </span>
                      )}
                      {doc.type === "proposal" && doc.contractId && (
                        <span className="inline-flex items-center gap-1 text-[10px] bg-purple-50 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800 text-purple-700 dark:text-purple-300 rounded-full px-2 py-0.5" data-testid={`chip-chain-contract-${doc.id}`}>
                          <FileSignature className="h-2.5 w-2.5" /> → Contract
                        </span>
                      )}
                      {doc.type === "invoice" && doc.contractId && (
                        <span className="inline-flex items-center gap-1 text-[10px] bg-purple-50 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800 text-purple-700 dark:text-purple-300 rounded-full px-2 py-0.5" data-testid={`chip-chain-src-contract-${doc.id}`}>
                          <FileSignature className="h-2.5 w-2.5" /> Source Contract
                        </span>
                      )}
                      {doc.archivedDocumentId && (
                        <a href={`/api/dam-documents/${doc.archivedDocumentId}/download`} target="_blank" rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[10px] bg-slate-50 dark:bg-slate-900/30 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 rounded-full px-2 py-0.5 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                          data-testid={`link-chain-pdf-${doc.id}`}>
                          <ExternalLink className="h-2.5 w-2.5" /> PDF in Docs
                        </a>
                      )}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
                  {doc.signers && doc.signers.length > 0 && (
                    <Button size="sm" variant="ghost" className="h-7 w-7 p-0" title="Audit trail"
                      onClick={() => setExpandedAudit(expandedAudit === doc.id ? null : doc.id)}
                      data-testid={`btn-audit-${doc.id}`}>
                      <Shield className="h-3.5 w-3.5" />
                    </Button>
                  )}
                  {doc.hasVersions && (
                    <Button size="sm" variant="ghost" className="h-7 w-7 p-0" title="Version history"
                      onClick={() => setVersionDrawer({ type: doc.type === "file" ? "dam" : doc.type as any, id: doc.id, title: doc.title })}
                      data-testid={`btn-history-${doc.id}`}>
                      <History className="h-3.5 w-3.5" />
                    </Button>
                  )}
                  {/* View — opens download URL in new tab for all types */}
                  <Button size="sm" variant="ghost" className="h-7 w-7 p-0" title="View document"
                    onClick={() => {
                      const base = DOC_DOWNLOAD_ENDPOINTS[doc.type];
                      if (base) window.open(`${base}/${doc.id}/download`, "_blank");
                    }}
                    data-testid={`btn-view-doc-${doc.id}`}>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </Button>
                  {/* Download — all document types */}
                  <Button size="sm" variant="ghost" className="h-7 w-7 p-0" title="Download"
                    onClick={() => handleDownload(doc)} data-testid={`btn-download-doc-${doc.id}`}>
                    <Download className="h-3.5 w-3.5" />
                  </Button>
                  {/* Print — fetches doc data and renders a print-friendly HTML page */}
                  <Button size="sm" variant="ghost" className="h-7 w-7 p-0" title="Print document"
                    onClick={async () => {
                      const base = DOC_DOWNLOAD_ENDPOINTS[doc.type];
                      if (!base) return;
                      // HTML-escape helper to prevent XSS from user-controlled data
                      const esc = (s: unknown) => String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
                      try {
                        const r = await fetch(`${base}/${doc.id}/download`, { credentials: "include" });
                        const data = r.ok ? await r.json().catch(() => null) : null;
                        const win = window.open("", "_blank");
                        if (win) {
                          const d = data || {};
                          const rows = Object.entries(d)
                            .filter(([k]) => !["id","created_at","updated_at","body_json","line_items"].includes(k))
                            .map(([k,v]) => `<tr><th>${esc(k.replace(/_/g," "))}</th><td>${v != null && v !== "" ? esc(String(v).slice(0,200)) : "—"}</td></tr>`)
                            .join("");
                          win.document.write([
                            `<!DOCTYPE html><html><head><title>PayLink \u2014 ${esc(doc.title)}</title><style>`,
                            `body{font-family:sans-serif;max-width:800px;margin:40px auto;color:#111;padding:20px}`,
                            `h1{font-size:1.4rem;border-bottom:2px solid #0d9488;padding-bottom:8px;margin-bottom:20px}`,
                            `table{width:100%;border-collapse:collapse;margin:16px 0}`,
                            `th,td{text-align:left;padding:8px 12px;border:1px solid #ddd;font-size:.9rem}`,
                            `th{background:#f4f4f4;font-weight:600}.meta{color:#555;font-size:.85rem;margin:4px 0}`,
                            `@media print{body{margin:0}}`,
                            `</style></head><body>`,
                            `<h1>${esc(doc.title)}</h1>`,
                            `<p class="meta">Type: ${esc(doc.type)} &nbsp;|&nbsp; Status: ${esc(doc.status)} &nbsp;|&nbsp; Date: ${esc(new Date(doc.date).toLocaleDateString())}</p>`,
                            doc.amount ? `<p class="meta">Amount: ${esc(String(doc.amount))}</p>` : "",
                            doc.companyName ? `<p class="meta">Company: ${esc(String(doc.companyName))}</p>` : "",
                            (doc as any).contractorName ? `<p class="meta">Contractor: ${esc(String((doc as any).contractorName))}</p>` : "",
                            `<table><tbody>${rows}</tbody></table>`,
                            `<script>window.print();<\/script>`,
                            `</body></html>`,
                          ].join(""));
                          win.document.close();
                        }
                      } catch { toast({ title: "Print failed", variant: "destructive" }); }
                    }}
                    data-testid={`btn-print-doc-${doc.id}`}>
                    <Printer className="h-3.5 w-3.5" />
                  </Button>
                  {/* Email — gated by SMTP provider config; shown for sendable types */}
                  {(doc.type === "invoice" || doc.type === "proposal" || doc.type === "contract") && (
                    <Button size="sm" variant="ghost" className="h-7 w-7 p-0"
                      title={emailProviderConfigured ? "Send via email" : "Email provider not configured"}
                      disabled={emailSending === doc.id || !emailProviderConfigured}
                      onClick={() => handleEmailDoc(doc)} data-testid={`btn-email-doc-${doc.id}`}>
                      {emailSending === doc.id
                        ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        : <Mail className={cn("h-3.5 w-3.5", !emailProviderConfigured && "opacity-40")} />}
                    </Button>
                  )}
                  {canArchive && !doc.immutable && (doc.type === "proposal" || doc.type === "contract" || doc.type === "invoice") && (
                    <Button size="sm" variant="ghost" className="h-7 w-7 p-0 text-muted-foreground" title="Archive"
                      onClick={() => setArchiveConfirm({ id: doc.id, type: doc.type, title: doc.title })}
                      data-testid={`btn-archive-doc-${doc.id}`}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                  {doc.immutable && (
                    <span className="h-7 w-7 flex items-center justify-center text-muted-foreground/40" title="Final — cannot be archived">
                      <Lock className="h-3.5 w-3.5" />
                    </span>
                  )}
                </div>
              </div>
              {/* Audit trail expansion */}
              {expandedAudit === doc.id && doc.signers && doc.signers.length > 0 && (
                <div className="border-x border-b rounded-b-lg px-3 py-2 bg-muted/20 -mt-px" data-testid={`audit-trail-${doc.id}`}>
                  <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Signature Audit Trail</p>
                  <div className="space-y-1.5">
                    {doc.signers.map((signer, idx) => (
                      <div key={idx} className="flex items-center gap-3 text-xs">
                        <div className={cn("h-5 w-5 rounded-full flex items-center justify-center shrink-0",
                          signer.signedAt ? "bg-green-500" : "bg-muted-foreground/20")}>
                          {signer.signedAt ? <CheckCheck className="h-3 w-3 text-white" /> : <Clock className="h-3 w-3 text-muted-foreground" />}
                        </div>
                        <div className="flex-1 min-w-0">
                          <span className="font-medium">{signer.name || signer.email || "Unknown"}</span>
                          {signer.role && <span className="text-muted-foreground ml-1">({signer.role})</span>}
                          {signer.email && signer.name && <span className="text-muted-foreground ml-1">— {signer.email}</span>}
                        </div>
                        <div className={cn("shrink-0 font-medium", signer.signedAt ? "text-green-600" : "text-muted-foreground")}>
                          {signer.signedAt ? `Signed ${fmtDate(signer.signedAt)}` : "Pending signature"}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              </div>
            );
          })}
        </div>
      )}

      {/* Generated PDF Documents (from DMS) */}
      {damDocs.length > 0 && (
        <div className="mt-6 space-y-2">
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-muted-foreground" />
            <h3 className="text-sm font-semibold">Generated PDF Documents</h3>
            <span className="text-xs text-muted-foreground bg-muted px-1.5 py-0.5 rounded">{damDocs.length}</span>
          </div>
          <div className="space-y-1.5">
            {damDocs.map((d: any) => (
              <div key={d.id} className="border rounded-lg p-3 flex items-center gap-3 hover:bg-muted/30 transition-colors group" data-testid={`row-dms-pdf-${d.id}`}>
                <div className="h-9 w-9 rounded-lg flex items-center justify-center shrink-0 bg-rose-50 dark:bg-rose-950/30">
                  <FileText className="h-4 w-4 text-rose-600" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium truncate">{d.title || d.fileName || "PDF Document"}</p>
                  <div className="flex items-center gap-2 mt-0.5 text-xs text-muted-foreground flex-wrap">
                    <span className="capitalize">{(d.linkedEntityType || "").replace("contractor_", "")}</span>
                    {d.description && <><span>·</span><span className="truncate max-w-[200px]">{d.description}</span></>}
                    {d.createdAt && <><span>·</span><span>{new Date(d.createdAt).toLocaleDateString()}</span></>}
                    {d.fileSize && <><span>·</span><span>{(d.fileSize / 1024).toFixed(1)} KB</span></>}
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
                  <Button size="sm" variant="ghost" className="h-7 px-2 text-xs gap-1"
                    onClick={() => window.open(`/api/dam-documents/${d.id}/download`, "_blank")}
                    data-testid={`btn-view-pdf-${d.id}`} title="View PDF">
                    <ExternalLink className="h-3.5 w-3.5" /> View
                  </Button>
                  <Button size="sm" variant="ghost" className="h-7 px-2 text-xs gap-1"
                    onClick={() => {
                      const a = document.createElement("a");
                      a.href = `/api/dam-documents/${d.id}/download`;
                      a.download = d.fileName || "document.pdf";
                      a.click();
                    }}
                    data-testid={`btn-download-pdf-${d.id}`} title="Download PDF">
                    <Download className="h-3.5 w-3.5" /> PDF
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Archive confirm dialog */}
      <Dialog open={!!archiveConfirm} onOpenChange={v => !v && setArchiveConfirm(null)}>
        <DialogContent data-testid="dialog-archive-confirm">
          <DialogHeader>
            <DialogTitle>Archive Document?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">This will archive <strong>{archiveConfirm?.title}</strong>. Archived documents are hidden from the active list but remain in the audit trail.</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setArchiveConfirm(null)}>Cancel</Button>
            <Button variant="destructive" onClick={() => archiveConfirm && archiveMutation.mutate(archiveConfirm)} disabled={archiveMutation.isPending} data-testid="btn-confirm-archive">
              {archiveMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null} Archive
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Version history drawer */}
      {versionDrawer && (
        <VersionHistoryDrawer
          open={!!versionDrawer}
          onClose={() => setVersionDrawer(null)}
          entityType={versionDrawer.type}
          entityId={versionDrawer.id}
          entityTitle={versionDrawer.title}
        />
      )}
    </div>
  );
}

// ─── Messages Section ─────────────────────────────────────────────────────────

function MessagesSection({ onNavigate }: { onNavigate: (s: HubSection, entityId?: string) => void }) {
  const [typeFilter, setTypeFilter] = useState("all");
  const [readFilter, setReadFilter] = useState("all");

  const { data: notifications = [], isLoading } = useQuery<ContractorNotification[]>({
    queryKey: ["/api/contractor-notifications"],
    select: (data: any) => snakeToCamel(data) as ContractorNotification[],
  });

  const markReadMutation = useMutation({
    mutationFn: (id: string) => apiRequest("PATCH", `/api/contractor-notifications/${id}/read`, {}),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/contractor-notifications"] }),
  });

  const markAllReadMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/contractor-notifications/mark-all-read", {}),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/contractor-notifications"] }),
  });

  const filtered = notifications.filter(n => {
    const matchType = typeFilter === "all" ||
      (typeFilter === "proposal" && n.notificationType.startsWith("proposal")) ||
      (typeFilter === "contract" && n.notificationType.startsWith("contract")) ||
      (typeFilter === "invoice" && n.notificationType.startsWith("invoice")) ||
      (typeFilter === "payment" && n.notificationType.startsWith("payment"));
    const matchRead = readFilter === "all" ||
      (readFilter === "unread" && !n.isRead) ||
      (readFilter === "read" && n.isRead);
    return matchType && matchRead;
  });

  const unreadCount = notifications.filter(n => !n.isRead).length;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div>
          <h2 className="text-lg font-semibold">Messages & Notifications</h2>
          <p className="text-sm text-muted-foreground">All activity notifications for your workflow events</p>
        </div>
        {unreadCount > 0 && (
          <Button size="sm" variant="outline" onClick={() => markAllReadMutation.mutate()} disabled={markAllReadMutation.isPending} data-testid="btn-mark-all-read-messages">
            {markAllReadMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : <CheckCheck className="h-3.5 w-3.5 mr-1" />}
            Mark all read ({unreadCount})
          </Button>
        )}
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <Select value={typeFilter} onValueChange={setTypeFilter}>
          <SelectTrigger className="h-8 w-40" data-testid="select-notification-type">
            <Filter className="h-3.5 w-3.5 mr-1 text-muted-foreground" />
            <SelectValue placeholder="Event Type" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Events</SelectItem>
            <SelectItem value="proposal">Proposals</SelectItem>
            <SelectItem value="contract">Contracts</SelectItem>
            <SelectItem value="invoice">Invoices</SelectItem>
            <SelectItem value="payment">Payments</SelectItem>
          </SelectContent>
        </Select>
        <Select value={readFilter} onValueChange={setReadFilter}>
          <SelectTrigger className="h-8 w-36" data-testid="select-notification-read-status">
            <SelectValue placeholder="All" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All</SelectItem>
            <SelectItem value="unread">Unread only</SelectItem>
            <SelectItem value="read">Read only</SelectItem>
          </SelectContent>
        </Select>
        {(typeFilter !== "all" || readFilter !== "all") && (
          <Button size="sm" variant="ghost" className="h-8 text-xs" onClick={() => { setTypeFilter("all"); setReadFilter("all"); }}>
            <X className="h-3.5 w-3.5 mr-1" /> Clear filters
          </Button>
        )}
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-12 border border-dashed rounded-lg text-muted-foreground">
          <BellOff className="h-10 w-10 mx-auto mb-3 opacity-30" />
          <p className="font-medium">{notifications.length === 0 ? "No notifications yet" : "No notifications match your filter"}</p>
          <p className="text-xs mt-1">Notifications are generated as you interact with proposals, contracts, and invoices</p>
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map(n => {
            const Icon = getNotificationIcon(n.notificationType);
            const color = getNotificationColor(n.notificationType);
            return (
              <div
                key={n.id}
                className={cn(
                  "flex items-start gap-3 p-3 rounded-lg border transition-colors cursor-pointer hover:bg-muted/30",
                  !n.isRead ? "bg-primary/5 border-primary/20" : "bg-background"
                )}
                data-testid={`notification-row-${n.id}`}
                onClick={() => {
                  if (!n.isRead) markReadMutation.mutate(n.id);
                  if (n.actionUrl) {
                    const url = new URL(n.actionUrl, window.location.href);
                    const section = url.searchParams.get("section") as HubSection | null;
                    const entityId = url.searchParams.get("id") || n.entityId || undefined;
                    if (section) onNavigate(section, entityId);
                  }
                }}
              >
                <div className={cn("mt-0.5 h-8 w-8 shrink-0 rounded-full flex items-center justify-center", !n.isRead ? "bg-primary/10" : "bg-muted")}>
                  <Icon className={cn("h-4 w-4", color)} />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <p className={cn("text-sm leading-tight", !n.isRead && "font-semibold")}>{n.title}</p>
                    <span className="text-[10px] text-muted-foreground shrink-0">{fmtRelativeTime(n.createdAt)}</span>
                  </div>
                  {n.body && <p className="text-xs text-muted-foreground mt-0.5">{n.body}</p>}
                  <div className="flex items-center gap-2 mt-1.5">
                    {n.entityType && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground capitalize">{n.entityType}</span>
                    )}
                    <span className="text-[10px] text-muted-foreground capitalize">{n.notificationType.replace(/_/g, " ")}</span>
                  </div>
                </div>
                {!n.isRead && (
                  <button
                    onClick={(e) => { e.stopPropagation(); markReadMutation.mutate(n.id); }}
                    className="text-xs text-primary hover:underline shrink-0 mt-0.5"
                    data-testid={`btn-mark-read-${n.id}`}
                  >
                    Mark read
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ─── Branding Section ─────────────────────────────────────────────────────────

function BrandingSection() {
  const { toast } = useToast();
  const [form, setForm] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);
  const [logoPreview, setLogoPreview] = useState<string | null>(null);
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [removeLogo, setRemoveLogo] = useState(false);
  const logoInputRef = useRef<HTMLInputElement>(null);

  const { data: currentUser } = useQuery<any>({ queryKey: ["/api/auth/me"] });
  const sectionIsAdmin = currentUser?.role === "admin" || currentUser?.role === "manager" ||
    (currentUser?.role || "").startsWith("tenant_") || (currentUser?.role || "").startsWith("platform_");

  const { data: branding, isLoading } = useQuery<any>({
    queryKey: ["/api/contractor-branding"],
    enabled: !sectionIsAdmin,
    queryFn: async () => {
      const r = await fetch("/api/contractor-branding", { credentials: "include" });
      if (r.status === 404) return null;
      return r.ok ? r.json() : null;
    },
  });

  useEffect(() => {
    if (branding && !dirty) {
      setForm({
        businessName: branding.business_name || "",
        contactName: branding.contact_name || "",
        tagline: branding.tagline || "",
        primaryColor: branding.primary_color || "#0f766e",
        secondaryColor: branding.secondary_color || "#64748b",
        websiteUrl: branding.website_url || "",
        licenseNumber: branding.license_number || "",
        signatureText: branding.signature_text || "",
        coverNote: branding.cover_note || "",
        footerText: branding.footer_text || "",
        insuranceInfo: branding.insurance_info || "",
        address: branding.address || "",
        phone: branding.phone || "",
        contactEmail: branding.contact_email || "",
      });
      if (branding.logo_url || branding.logo_path) setLogoPreview(branding.logo_url || branding.logo_path);
    }
  }, [branding, dirty]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const fd = new FormData();
      Object.entries(form).forEach(([k, v]) => fd.append(k, v ?? ""));
      if (logoFile) fd.append("logo", logoFile);
      // Explicitly signal logo removal — server MUST set logo_url/logo_path to NULL (not COALESCE)
      if (removeLogo) fd.append("removeLogo", "true");
      const r = await fetch("/api/contractor-branding", { method: "POST", credentials: "include", body: fd });
      if (!r.ok) { const e = await r.json(); throw new Error(e.message); }
      return r.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-branding"] });
      toast({ title: "Branding saved" });
      setDirty(false); setLogoFile(null); setRemoveLogo(false);
    },
    onError: (e: any) => toast({ title: e?.message || "Save failed", variant: "destructive" }),
  });

  function upd(k: string, v: string) { setForm(f => ({ ...f, [k]: v })); setDirty(true); }

  function handleLogoChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setLogoFile(file); setRemoveLogo(false); setDirty(true);
    const reader = new FileReader();
    reader.onload = ev => setLogoPreview(ev.target?.result as string);
    reader.readAsDataURL(file);
  }

  if (sectionIsAdmin) return (
    <div className="flex flex-col items-center justify-center py-16 text-center gap-3" data-testid="branding-admin-notice">
      <Briefcase className="h-10 w-10 text-muted-foreground/50" />
      <h3 className="font-medium text-base">Branding is a Contractor Feature</h3>
      <p className="text-sm text-muted-foreground max-w-sm">Profile & Branding lets contractors customize how proposals appear to clients. This section is only available for contractor accounts.</p>
    </div>
  );

  if (isLoading) return <div className="flex items-center justify-center py-12"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>;

  const accentColor = form.primaryColor || "#0f766e";

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold">Profile & Branding</h2>
          <p className="text-sm text-muted-foreground">Customize how your proposals and invoices look to clients</p>
        </div>
        <Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending || !dirty} data-testid="btn-save-branding">
          {saveMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
          Save Changes
        </Button>
      </div>

      {/* Logo Upload */}
      <Card>
        <CardContent className="p-5 space-y-4">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide flex items-center gap-1.5"><Image className="h-3.5 w-3.5" /> Logo</p>
          <div className="flex items-center gap-4">
            <div className="h-20 w-20 rounded-lg border-2 border-dashed flex items-center justify-center bg-muted/30 overflow-hidden shrink-0"
              style={{ borderColor: logoPreview ? accentColor : undefined }}>
              {logoPreview
                ? <img src={logoPreview} alt="Logo" className="h-full w-full object-contain" />
                : <Image className="h-8 w-8 text-muted-foreground/40" />}
            </div>
            <div className="space-y-2">
              <input ref={logoInputRef} type="file" accept="image/*" className="hidden" onChange={handleLogoChange} data-testid="input-logo-file" />
              <Button size="sm" variant="outline" onClick={() => logoInputRef.current?.click()} data-testid="btn-upload-logo">
                <Upload className="h-3.5 w-3.5 mr-1" /> {logoPreview ? "Change Logo" : "Upload Logo"}
              </Button>
              {logoPreview && (
                <Button size="sm" variant="ghost" className="text-red-500 text-xs" onClick={() => { setLogoPreview(null); setLogoFile(null); setRemoveLogo(true); setDirty(true); }} data-testid="btn-remove-logo">
                  Remove Logo
                </Button>
              )}
              <p className="text-xs text-muted-foreground">PNG, JPG or SVG · Max 2MB · Appears on proposals & invoices</p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Business Identity */}
      <Card>
        <CardContent className="p-5 space-y-4">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide flex items-center gap-1.5"><Briefcase className="h-3.5 w-3.5" /> Business Identity</p>
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2 sm:col-span-1">
              <Label>Business / Company Name</Label>
              <Input value={form.businessName || ""} onChange={e => upd("businessName", e.target.value)} placeholder="Your business or trading name" data-testid="input-brand-name" />
            </div>
            <div className="col-span-2 sm:col-span-1">
              <Label>Contact Name</Label>
              <Input value={form.contactName || ""} onChange={e => upd("contactName", e.target.value)} placeholder="Your name or primary contact" data-testid="input-brand-contact-name" />
            </div>
            <div className="col-span-2">
              <Label>Tagline</Label>
              <Input value={form.tagline || ""} onChange={e => upd("tagline", e.target.value)} placeholder="Your professional tagline" data-testid="input-brand-tagline" />
            </div>
            <div className="col-span-2">
              <Label>Address</Label>
              <Input value={form.address || ""} onChange={e => upd("address", e.target.value)} placeholder="123 Main St, City, State ZIP" data-testid="input-brand-address" />
            </div>
            <div>
              <Label>Phone</Label>
              <div className="relative">
                <Phone className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input className="pl-8" value={form.phone || ""} onChange={e => upd("phone", e.target.value)} placeholder="(555) 000-0000" data-testid="input-brand-phone" />
              </div>
            </div>
            <div>
              <Label>Email</Label>
              <div className="relative">
                <Mail className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input className="pl-8" type="email" value={form.contactEmail || ""} onChange={e => upd("contactEmail", e.target.value)} placeholder="you@business.com" data-testid="input-brand-email" />
              </div>
            </div>
            <div>
              <Label>Website</Label>
              <div className="relative">
                <Globe className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input className="pl-8" value={form.websiteUrl || ""} onChange={e => upd("websiteUrl", e.target.value)} placeholder="https://yoursite.com" data-testid="input-brand-website" />
              </div>
            </div>
            <div>
              <Label>License Number</Label>
              <Input value={form.licenseNumber || ""} onChange={e => upd("licenseNumber", e.target.value)} placeholder="Contractor license #" data-testid="input-brand-license" />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Colors */}
      <Card>
        <CardContent className="p-5 space-y-4">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide flex items-center gap-1.5"><Paintbrush className="h-3.5 w-3.5" /> Brand Colors</p>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>Primary Color</Label>
              <div className="flex items-center gap-2 mt-1">
                <input type="color" value={form.primaryColor || "#0f766e"} onChange={e => upd("primaryColor", e.target.value)} className="h-9 w-12 rounded border cursor-pointer" data-testid="input-brand-primary-color" />
                <Input value={form.primaryColor || "#0f766e"} onChange={e => upd("primaryColor", e.target.value)} className="flex-1 font-mono text-sm" data-testid="input-brand-primary-color-hex" />
              </div>
            </div>
            <div>
              <Label>Accent Color</Label>
              <div className="flex items-center gap-2 mt-1">
                <input type="color" value={form.secondaryColor || "#64748b"} onChange={e => upd("secondaryColor", e.target.value)} className="h-9 w-12 rounded border cursor-pointer" data-testid="input-brand-secondary-color" />
                <Input value={form.secondaryColor || "#64748b"} onChange={e => upd("secondaryColor", e.target.value)} className="flex-1 font-mono text-sm" data-testid="input-brand-secondary-color-hex" />
              </div>
            </div>
          </div>
          {/* Color swatch palette */}
          <div className="flex gap-2 flex-wrap">
            {["#0f766e","#0369a1","#7c3aed","#be123c","#b45309","#166534","#1e40af","#334155"].map(c => (
              <button key={c} className={cn("h-6 w-6 rounded-full border-2 transition-transform hover:scale-110", form.primaryColor === c ? "border-foreground scale-110" : "border-transparent")}
                style={{ background: c }} onClick={() => upd("primaryColor", c)} title={c} data-testid={`swatch-${c.replace("#","")}`} />
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Proposal Text */}
      <Card>
        <CardContent className="p-5 space-y-4">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide flex items-center gap-1.5"><FileText className="h-3.5 w-3.5" /> Document Text</p>
          <div className="space-y-3">
            <div>
              <Label>Cover Note</Label>
              <Textarea value={form.coverNote || ""} onChange={e => upd("coverNote", e.target.value)} placeholder="Thank you for the opportunity to submit this proposal..." rows={3} data-testid="textarea-brand-cover" />
            </div>
            <div>
              <Label>Closing / Signature Text</Label>
              <Textarea value={form.signatureText || ""} onChange={e => upd("signatureText", e.target.value)} placeholder="Respectfully submitted..." rows={2} data-testid="textarea-brand-signature" />
            </div>
            <div>
              <Label>Footer Text</Label>
              <Input value={form.footerText || ""} onChange={e => upd("footerText", e.target.value)} placeholder="Footer displayed on proposals & invoices" data-testid="input-brand-footer" />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Live Preview */}
      <div className="rounded-lg border-2 p-4" style={{ borderColor: accentColor }}>
        <p className="text-xs font-semibold mb-3 flex items-center gap-1.5 text-muted-foreground"><Eye className="h-3.5 w-3.5" /> Live Preview</p>
        <div className="rounded border bg-white dark:bg-background p-4 space-y-3">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3">
              {logoPreview && <img src={logoPreview} alt="Logo" className="h-10 w-10 object-contain rounded" />}
              <div>
                <p className="font-bold text-sm" style={{ color: accentColor }}>{form.businessName || "Your Business Name"}</p>
                {form.tagline && <p className="text-xs text-muted-foreground">{form.tagline}</p>}
                {form.contactName && <p className="text-xs text-muted-foreground">{form.contactName}</p>}
              </div>
            </div>
            <div className="text-right text-xs text-muted-foreground space-y-0.5">
              {form.address && <p>{form.address}</p>}
              {form.phone && <p>{form.phone}</p>}
              {form.contactEmail && <p>{form.contactEmail}</p>}
              {form.websiteUrl && <p>{form.websiteUrl}</p>}
              {form.licenseNumber && <p>Lic. #{form.licenseNumber}</p>}
            </div>
          </div>
          <div className="h-px w-full" style={{ background: accentColor, opacity: 0.3 }} />
          {form.coverNote && <p className="text-xs italic text-muted-foreground">{form.coverNote.slice(0,120)}{form.coverNote.length > 120 ? "..." : ""}</p>}
          {form.footerText && <p className="text-xs text-center text-muted-foreground border-t pt-2 mt-2">{form.footerText}</p>}
        </div>
      </div>
    </div>
  );
}

// ─── Settings Section ─────────────────────────────────────────────────────────

const NOTIFICATION_EVENTS = [
  { key: "contract_sent", label: "Contract Sent", desc: "When a contract is sent to a contractor for review" },
  { key: "signature_requested", label: "Signature Requested", desc: "When a signer is added and signature is needed" },
  { key: "signature_complete", label: "Signature Complete", desc: "When all signers have signed a contract" },
  { key: "contract_activated", label: "Contract Activated", desc: "When a contract is marked active" },
  { key: "contract_expiring", label: "Contract Expiring Soon", desc: "When a contract is within the expiry warning window" },
  { key: "contract_voided", label: "Contract Voided", desc: "When a contract is voided or terminated" },
  { key: "invoice_submitted", label: "Invoice Submitted", desc: "When a contractor submits an invoice for approval" },
  { key: "invoice_approved", label: "Invoice Approved", desc: "When an invoice is approved" },
  { key: "invoice_rejected", label: "Invoice Rejected", desc: "When an invoice is rejected" },
  { key: "invoice_paid", label: "Invoice Paid", desc: "When payment is recorded against an invoice" },
  { key: "budget_override_requested", label: "Budget Override Requested", desc: "When an invoice exceeds contract budget" },
  { key: "proposal_approved", label: "Proposal Approved", desc: "When a proposal is approved by the company" },
];

const PERMISSION_ROLES = ["contractor", "reviewer", "finance_approver", "tenant_admin", "global_admin"];
const PERMISSION_ACTIONS = [
  { key: "create_proposal", label: "Create Proposal" },
  { key: "submit_proposal", label: "Submit Proposal" },
  { key: "approve_proposal", label: "Approve Proposal" },
  { key: "counter_proposal", label: "Counter Proposal" },
  { key: "generate_contract", label: "Generate Contract" },
  { key: "sign_contract", label: "Sign Contract" },
  { key: "create_invoice", label: "Create Invoice" },
  { key: "approve_invoice", label: "Approve Invoice" },
  { key: "record_payment", label: "Record Payment" },
  { key: "manage_templates", label: "Manage Templates" },
  { key: "configure_workflow", label: "Configure Workflow" },
];

const DEFAULT_MATRIX: Record<string, Record<string, boolean>> = {
  contractor: { create_proposal: true, submit_proposal: true, approve_proposal: false, counter_proposal: true, generate_contract: false, sign_contract: true, create_invoice: true, approve_invoice: false, record_payment: false, manage_templates: false, configure_workflow: false },
  reviewer: { create_proposal: false, submit_proposal: false, approve_proposal: true, counter_proposal: true, generate_contract: false, sign_contract: false, create_invoice: false, approve_invoice: false, record_payment: false, manage_templates: false, configure_workflow: false },
  finance_approver: { create_proposal: false, submit_proposal: false, approve_proposal: false, counter_proposal: false, generate_contract: false, sign_contract: false, create_invoice: false, approve_invoice: true, record_payment: true, manage_templates: false, configure_workflow: false },
  tenant_admin: { create_proposal: true, submit_proposal: true, approve_proposal: true, counter_proposal: true, generate_contract: true, sign_contract: true, create_invoice: true, approve_invoice: true, record_payment: true, manage_templates: true, configure_workflow: true },
  global_admin: { create_proposal: true, submit_proposal: true, approve_proposal: true, counter_proposal: true, generate_contract: true, sign_contract: true, create_invoice: true, approve_invoice: true, record_payment: true, manage_templates: true, configure_workflow: true },
};

function SettingsSection() {
  const { toast } = useToast();
  const [settingsTab, setSettingsTab] = useState("templates");
  const [tplDialog, setTplDialog] = useState<{open: boolean; tpl?: any}>({ open: false });
  const [tplForm, setTplForm] = useState<Record<string, any>>({});
  const [wfDirty, setWfDirty] = useState(false);
  const [wfForm, setWfForm] = useState<Record<string, any>>({});
  const [matrix, setMatrix] = useState<Record<string, Record<string, boolean>>>(DEFAULT_MATRIX);
  const [notifRules, setNotifRules] = useState<Record<string, {inApp: boolean; email: boolean; sms: boolean}>>({});
  const [matrixDirty, setMatrixDirty] = useState(false);
  const [notifDirty, setNotifDirty] = useState(false);

  const { data: currentUser } = useQuery<any>({ queryKey: ["/api/auth/me"] });
  const isAdmin = currentUser?.role === "admin" || currentUser?.role === "owner" || currentUser?.role === "manager" || currentUser?.role === "supervisor" ||
    (currentUser?.role || "").startsWith("tenant_") || (currentUser?.role || "").startsWith("platform_");
  const isPlatformUser = (currentUser?.role || "").startsWith("platform_");
  const isPlatformAdmin = currentUser?.role === "platform_super_admin" || currentUser?.role === "platform_admin";

  const { data: smtpConfig } = useQuery<{host?: string; enabled?: boolean} | null>({
    queryKey: ["/api/admin/smtp-config"],
    enabled: isAdmin,
    queryFn: async () => { const r = await fetch("/api/admin/smtp-config", { credentials: "include" }); return r.ok ? r.json() : null; },
  });
  const { data: smsConfig } = useQuery<{sid?: string; enabled?: boolean} | null>({
    queryKey: ["/api/admin/sms-config"],
    enabled: isAdmin,
    queryFn: async () => { const r = await fetch("/api/admin/sms-config", { credentials: "include" }); return r.ok ? r.json() : null; },
  });
  const emailConfigured = !!(smtpConfig?.host);
  const smsConfigured = !!(smsConfig?.sid);

  const { data: templates = [], refetch: refetchTemplates } = useQuery<any[]>({
    queryKey: ["/api/contractor-templates/admin-all"],
    enabled: isAdmin,
    queryFn: async () => {
      const r = await fetch("/api/contractor-templates/admin-all", { credentials: "include" });
      return r.ok ? r.json() : [];
    },
  });

  const { data: wfSettings } = useQuery<any>({
    queryKey: ["/api/contractor-workflow-settings"],
    enabled: isAdmin,
    queryFn: async () => {
      const r = await fetch("/api/contractor-workflow-settings", { credentials: "include" });
      return r.ok ? r.json() : {};
    },
  });

  useEffect(() => {
    if (wfSettings && !wfDirty) {
      setWfForm({
        minReviewers: wfSettings.minReviewers ?? 1,
        reviewMode: wfSettings.reviewMode ?? "parallel",
        tradeEnabled: wfSettings.tradeEnabled ?? true,
        contractSigOverdueDays: wfSettings.contractSigOverdueDays ?? 7,
        contractRenewalWarningDays: wfSettings.contractRenewalWarningDays ?? 30,
        contractExpiryWarningDays: wfSettings.contractExpiryWarningDays ?? 14,
        invoiceDueReminderDays: wfSettings.invoiceDueReminderDays ?? 3,
        invoiceOverdueReminderDays: wfSettings.invoiceOverdueReminderDays ?? 1,
        contractRenegotiationWarningDays: wfSettings.contractRenegotiationWarningDays ?? 14,
        reviewerPool: wfSettings.reviewerPool ?? "",
        documentRetentionMonths: wfSettings.documentRetentionMonths ?? 84,
        documentArchiveAfterDays: wfSettings.documentArchiveAfterDays ?? 365,
        autoArchiveEnabled: wfSettings.autoArchiveEnabled ?? false,
      });
      if (wfSettings.notificationRules && Object.keys(wfSettings.notificationRules).length > 0) {
        setNotifRules(wfSettings.notificationRules);
      } else {
        const defaults: Record<string, {inApp: boolean; email: boolean; sms: boolean}> = {};
        NOTIFICATION_EVENTS.forEach(e => { defaults[e.key] = { inApp: true, email: true, sms: false }; });
        setNotifRules(defaults);
      }
      if (wfSettings.permissionMatrix && Object.keys(wfSettings.permissionMatrix).length > 0) {
        setMatrix({ ...DEFAULT_MATRIX, ...wfSettings.permissionMatrix });
      }
    }
  }, [wfSettings, wfDirty]);

  // Template mutations
  const createTplMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/contractor-templates", tplForm),
    onSuccess: () => { refetchTemplates(); setTplDialog({ open: false }); toast({ title: "Template created" }); },
    onError: (e: any) => toast({ title: e?.message || "Failed", variant: "destructive" }),
  });
  const updateTplMutation = useMutation({
    mutationFn: () => apiRequest("PATCH", `/api/contractor-templates/${tplDialog.tpl?.id}`, tplForm),
    onSuccess: () => { refetchTemplates(); setTplDialog({ open: false }); toast({ title: "Template updated" }); },
    onError: (e: any) => toast({ title: e?.message || "Failed", variant: "destructive" }),
  });
  const toggleTplMutation = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      apiRequest("PATCH", `/api/contractor-templates/${id}`, { isActive }),
    onSuccess: () => { refetchTemplates(); toast({ title: "Template updated" }); },
    onError: (e: any) => toast({ title: e?.message || "Failed", variant: "destructive" }),
  });
  const setDefaultTplMutation = useMutation({
    mutationFn: (id: string) => apiRequest("PATCH", `/api/contractor-templates/${id}/set-default`, {}),
    onSuccess: () => { refetchTemplates(); toast({ title: "Default set" }); },
    onError: (e: any) => toast({ title: e?.message || "Failed", variant: "destructive" }),
  });

  // Workflow/reminder settings save
  const saveWfMutation = useMutation({
    mutationFn: () => apiRequest("PUT", "/api/contractor-workflow-settings", {
      ...wfForm, notificationRules: notifRules, permissionMatrix: matrix,
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-workflow-settings"] });
      setWfDirty(false); setMatrixDirty(false); setNotifDirty(false);
      toast({ title: "Settings saved" });
    },
    onError: (e: any) => toast({ title: e?.message || "Failed to save settings", variant: "destructive" }),
  });

  function updWf(k: string, v: any) { setWfForm(f => ({ ...f, [k]: v })); setWfDirty(true); }
  function toggleMatrix(role: string, action: string) {
    setMatrix(m => ({ ...m, [role]: { ...(m[role] || {}), [action]: !(m[role]?.[action]) } }));
    setMatrixDirty(true);
  }
  function toggleNotif(key: string, channel: "inApp"|"email"|"sms") {
    setNotifRules(r => ({ ...r, [key]: { ...(r[key] || { inApp: true, email: false, sms: false }), [channel]: !r[key]?.[channel] } }));
    setNotifDirty(true);
  }

  if (!isAdmin) return (
    <div className="flex flex-col items-center justify-center py-16 text-center gap-3">
      <Settings className="h-10 w-10 text-muted-foreground/50" />
      <h3 className="font-medium">Settings are admin-only</h3>
      <p className="text-sm text-muted-foreground max-w-sm">Contact your administrator to change workflow settings.</p>
    </div>
  );

  const TABS = [
    { id: "templates", label: "Templates", icon: Layers },
    { id: "workflow", label: "Workflow", icon: SlidersHorizontal },
    { id: "reminders", label: "Reminders", icon: Bell },
    { id: "notifications", label: "Notifications", icon: Bell },
    { id: "permissions", label: "Permissions", icon: Shield },
    { id: "retention", label: "Retention", icon: Archive },
    { id: "invoice-terms", label: "Invoice Terms", icon: FileCheck },
  ];

  const { data: retentionPolicy, refetch: refetchRetention } = useQuery<any>({
    queryKey: ["/api/tenant-retention-policy"],
    enabled: isAdmin,
    queryFn: async () => {
      const r = await fetch("/api/tenant-retention-policy", { credentials: "include" });
      return r.ok ? r.json() : null;
    },
  });
  const [retForm, setRetForm] = useState<Record<string, any>>({});
  const [retDirty, setRetDirty] = useState(false);
  useEffect(() => {
    if (retentionPolicy && !retDirty) {
      setRetForm({
        draftProposalRetentionDays: retentionPolicy.draft_proposal_retention_days ?? 365,
        rejectedProposalRetentionDays: retentionPolicy.rejected_proposal_retention_days ?? 365,
        draftContractRetentionDays: retentionPolicy.draft_contract_retention_days ?? 365,
        rejectedContractRetentionDays: retentionPolicy.rejected_contract_retention_days ?? 365,
        draftInvoiceRetentionDays: retentionPolicy.draft_invoice_retention_days ?? 365,
        rejectedInvoiceRetentionDays: retentionPolicy.rejected_invoice_retention_days ?? 365,
        finalBusinessDocumentRetentionDays: retentionPolicy.final_business_document_retention_days ?? "",
        auditLogRetentionDays: retentionPolicy.audit_log_retention_days ?? "",
        autoArchiveEnabled: retentionPolicy.auto_archive_enabled ?? true,
        autoDeleteEnabled: retentionPolicy.auto_delete_enabled ?? false,
      });
    }
  }, [retentionPolicy, retDirty]);
  const saveRetentionMutation = useMutation({
    mutationFn: () => apiRequest("PUT", "/api/tenant-retention-policy", retForm),
    onSuccess: () => { refetchRetention(); setRetDirty(false); toast({ title: "Retention policy saved" }); },
    onError: (e: any) => toast({ title: e?.message || "Failed to save retention policy", variant: "destructive" }),
  });
  const runRetentionMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/tenant-retention-policy/run-cleanup", {}),
    onSuccess: (data: any) => toast({ title: "Cleanup complete", description: `${data?.archived ?? 0} document(s) archived.` }),
    onError: (e: any) => toast({ title: e?.message || "Cleanup failed", variant: "destructive" }),
  });

  const [termsForm, setTermsForm] = useState<Record<string, any>>({
    allowTradeBarter: false, allowRentCredit: false,
    requireWrittenApprovalNonCash: true, requireDocumentationBeforePayment: true,
    allowSetoffDefectiveWork: true, showCaliforniaLateFee: true, customPaymentTermsText: "",
  });
  const [termsDirty, setTermsDirty] = useState(false);

  const { data: termSettingsData } = useQuery<any>({
    queryKey: ["/api/invoice-term-settings"],
    enabled: isAdmin,
    queryFn: async () => {
      const r = await fetch("/api/invoice-term-settings", { credentials: "include" });
      return r.ok ? r.json() : {};
    },
  });

  useEffect(() => {
    if (termSettingsData && !termsDirty) {
      setTermsForm({
        allowTradeBarter: termSettingsData.allowTradeBarter ?? false,
        allowRentCredit: termSettingsData.allowRentCredit ?? false,
        requireWrittenApprovalNonCash: termSettingsData.requireWrittenApprovalNonCash ?? true,
        requireDocumentationBeforePayment: termSettingsData.requireDocumentationBeforePayment ?? true,
        allowSetoffDefectiveWork: termSettingsData.allowSetoffDefectiveWork ?? true,
        showCaliforniaLateFee: termSettingsData.showCaliforniaLateFee ?? true,
        customPaymentTermsText: termSettingsData.customPaymentTermsText ?? "",
      });
    }
  }, [termSettingsData, termsDirty]);

  const saveTermsMutation = useMutation({
    mutationFn: () => apiRequest("PUT", "/api/invoice-term-settings", termsForm),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/invoice-term-settings"] });
      setTermsDirty(false);
      toast({ title: "Invoice terms saved" });
    },
    onError: (e: any) => toast({ title: e?.message || "Failed to save invoice terms", variant: "destructive" }),
  });

  const hasUnsaved = wfDirty || matrixDirty || notifDirty || termsDirty;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold">Settings</h2>
          <p className="text-sm text-muted-foreground">Templates, workflow rules, reminders, and permissions</p>
        </div>
        {hasUnsaved && (
          <Button onClick={() => saveWfMutation.mutate()} disabled={saveWfMutation.isPending} data-testid="btn-save-settings">
            {saveWfMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
            Save Settings
          </Button>
        )}
      </div>

      {/* Tab bar */}
      <div className="flex gap-1 border-b pb-0">
        {TABS.map(t => (
          <button key={t.id} onClick={() => setSettingsTab(t.id)}
            className={cn("flex items-center gap-1.5 px-3 py-2 text-sm border-b-2 -mb-px transition-colors",
              settingsTab === t.id ? "border-primary text-primary font-medium" : "border-transparent text-muted-foreground hover:text-foreground")}
            data-testid={`tab-settings-${t.id}`}>
            <t.icon className="h-3.5 w-3.5" /> {t.label}
          </button>
        ))}
      </div>

      {/* ── TEMPLATES TAB ── */}
      {settingsTab === "templates" && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-sm text-muted-foreground">{templates.length} template{templates.length !== 1 ? "s" : ""}</p>
            <Button size="sm" onClick={() => { setTplForm({ templateType: "proposal", isActive: true }); setTplDialog({ open: true }); }} data-testid="btn-new-template">
              <Plus className="h-4 w-4 mr-1" /> New Template
            </Button>
          </div>
          {templates.length === 0 ? (
            <div className="text-center py-10 border border-dashed rounded-lg text-muted-foreground">
              <Layers className="h-8 w-8 mx-auto mb-2 opacity-30" />
              <p className="text-sm font-medium">No templates yet</p>
              <p className="text-xs mt-1">Create proposal or invoice templates for your team</p>
            </div>
          ) : (
            <div className="space-y-2">
              {templates.map((tpl: any) => (
                <div key={tpl.id} className={cn("border rounded-lg p-3 flex items-center gap-3", !tpl.is_active && "opacity-50")} data-testid={`row-template-${tpl.id}`}>
                  <div className={cn("h-8 w-8 rounded flex items-center justify-center shrink-0",
                    tpl.template_type === "proposal" ? "bg-blue-50 text-blue-600" : "bg-green-50 text-green-600")}>
                    {tpl.template_type === "proposal" ? <FileText className="h-4 w-4" /> : <Receipt className="h-4 w-4" />}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="text-sm font-medium">{tpl.name}</p>
                      <span className={cn("text-xs rounded px-1.5 py-0.5", tpl.is_active ? "bg-green-50 text-green-700" : "bg-gray-100 text-gray-500")}>
                        {tpl.is_active ? "Active" : "Disabled"}
                      </span>
                      {tpl.is_default && <span className="text-xs bg-primary/10 text-primary rounded px-1.5 py-0.5">Default</span>}
                      {tpl.is_global && <span className="text-xs bg-amber-50 text-amber-700 rounded px-1.5 py-0.5">Global</span>}
                    </div>
                    <div className="text-xs text-muted-foreground mt-0.5 flex gap-2">
                      <span className="capitalize">{tpl.template_type}</span>
                      {tpl.industry && <><span>·</span><span>{tpl.industry}</span></>}
                      {tpl.layout_variant && <><span>·</span><span className="capitalize">{tpl.layout_variant}</span></>}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {(tpl.is_global || !tpl.company_id) && !isPlatformAdmin ? (
                      <span className="text-xs px-2 py-0.5 rounded bg-muted text-muted-foreground" title="Global template — read-only for tenant admins">Global</span>
                    ) : (
                      <>
                        {!tpl.is_default && tpl.is_active && (
                          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setDefaultTplMutation.mutate(tpl.id)} data-testid={`btn-set-default-${tpl.id}`}>Set Default</Button>
                        )}
                        <Button size="sm" variant="ghost" className="h-7 w-7 p-0" onClick={() => {
                          setTplForm(normalizeTemplate(tpl));
                          setTplDialog({ open: true, tpl });
                        }} data-testid={`btn-edit-tpl-${tpl.id}`}>
                          <Edit className="h-3.5 w-3.5" />
                        </Button>
                        <Button size="sm" variant="ghost" className="h-7 w-7 p-0 text-muted-foreground"
                          onClick={() => toggleTplMutation.mutate({ id: tpl.id, isActive: !tpl.is_active })} data-testid={`btn-toggle-tpl-${tpl.id}`}>
                          {tpl.is_active ? <XCircle className="h-3.5 w-3.5" /> : <CheckCircle className="h-3.5 w-3.5" />}
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ── WORKFLOW TAB ── */}
      {settingsTab === "workflow" && (
        <div className="space-y-4">
          <Card>
            <CardContent className="p-5 space-y-4">
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Approval Settings</p>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label>Minimum Reviewers</Label>
                  <Input type="number" min={1} max={10} value={wfForm.minReviewers ?? 1}
                    onChange={e => updWf("minReviewers", parseInt(e.target.value) || 1)} data-testid="input-min-reviewers" />
                  <p className="text-xs text-muted-foreground mt-1">How many reviewers must approve before submission proceeds</p>
                </div>
                <div>
                  <Label>Review Mode</Label>
                  <Select value={wfForm.reviewMode ?? "parallel"} onValueChange={v => updWf("reviewMode", v)}>
                    <SelectTrigger data-testid="select-review-mode"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="parallel">Parallel (any reviewer can approve)</SelectItem>
                      <SelectItem value="sequential">Sequential (reviewers approve in order)</SelectItem>
                      <SelectItem value="committee">Committee (all must approve)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <Separator />
              <div>
                <Label>Reviewer Pool — Authorized Approver Roles</Label>
                <p className="text-xs text-muted-foreground mb-2">Select the roles that are authorized to review and approve proposals and contracts. Users with these roles will be eligible reviewers.</p>
                <div className="flex flex-wrap gap-1.5" data-testid="reviewer-roles-multiselect">
                  {[
                    { value: "tenant_owner", label: "Owner" },
                    { value: "tenant_admin", label: "Admin" },
                    { value: "tenant_hr_admin", label: "HR Admin" },
                    { value: "tenant_payroll_admin", label: "Payroll Admin" },
                    { value: "tenant_finance_admin", label: "Finance Admin" },
                    { value: "tenant_manager", label: "Manager" },
                    { value: "tenant_supervisor", label: "Supervisor" },
                  ].map(role => {
                    const currentRoles = String(wfForm.reviewerPool || "").split(",").map(r => r.trim()).filter(Boolean);
                    const selected = currentRoles.includes(role.value);
                    return (
                      <button key={role.value} type="button"
                        onClick={() => {
                          const next = selected ? currentRoles.filter(r => r !== role.value) : [...currentRoles, role.value];
                          updWf("reviewerPool", next.join(", "));
                        }}
                        className={cn("text-xs px-2.5 py-1 rounded-full border transition-colors", selected ? "bg-primary text-primary-foreground border-primary" : "bg-background text-muted-foreground border-border hover:border-primary/50 hover:text-foreground")}
                        data-testid={`role-reviewer-${role.value}`}>
                        <Users className="h-2.5 w-2.5 inline mr-1" />{role.label}
                      </button>
                    );
                  })}
                </div>
                {wfForm.reviewerPool && (
                  <p className="text-xs text-muted-foreground mt-2">Selected: {String(wfForm.reviewerPool).split(",").map(r => r.trim()).filter(Boolean).join(", ") || "None"}</p>
                )}
              </div>
              <Separator />
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium">Enable Trade / Non-Cash Compensation</p>
                  <p className="text-xs text-muted-foreground">Allow proposals and invoices to include trade or barter components</p>
                </div>
                <button onClick={() => updWf("tradeEnabled", !wfForm.tradeEnabled)}
                  className={cn("relative inline-flex h-6 w-11 rounded-full transition-colors", wfForm.tradeEnabled ? "bg-primary" : "bg-muted-foreground/30")}
                  data-testid="toggle-trade-enabled">
                  <span className={cn("inline-block h-5 w-5 rounded-full bg-white shadow transition-transform mt-0.5",
                    wfForm.tradeEnabled ? "translate-x-5" : "translate-x-0.5")} />
                </button>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-5 space-y-4">
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Document Archive & Retention</p>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label>Retention Period (months)</Label>
                  <Input type="number" min={1} max={120} value={wfForm.documentRetentionMonths ?? 84}
                    onChange={e => updWf("documentRetentionMonths", parseInt(e.target.value) || 84)}
                    data-testid="input-doc-retention-months" />
                  <p className="text-xs text-muted-foreground mt-1">Auto-archive documents older than this period (default: 84 months / 7 years)</p>
                </div>
                <div>
                  <Label>Archive After Inactivity (days)</Label>
                  <Input type="number" min={30} max={3650} value={wfForm.documentArchiveAfterDays ?? 365}
                    onChange={e => updWf("documentArchiveAfterDays", parseInt(e.target.value) || 365)}
                    data-testid="input-doc-archive-after-days" />
                  <p className="text-xs text-muted-foreground mt-1">Archive completed/voided docs after this many days of inactivity</p>
                </div>
              </div>
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium">Auto-Archive Completed Contracts</p>
                  <p className="text-xs text-muted-foreground">Automatically move completed/voided contracts to the archive</p>
                </div>
                <button onClick={() => updWf("autoArchiveEnabled", !wfForm.autoArchiveEnabled)}
                  className={cn("relative inline-flex h-6 w-11 rounded-full transition-colors", wfForm.autoArchiveEnabled ? "bg-primary" : "bg-muted-foreground/30")}
                  data-testid="toggle-auto-archive">
                  <span className={cn("inline-block h-5 w-5 rounded-full bg-white shadow transition-transform mt-0.5",
                    wfForm.autoArchiveEnabled ? "translate-x-5" : "translate-x-0.5")} />
                </button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* ── REMINDERS TAB ── */}
      {settingsTab === "reminders" && (
        <div className="space-y-4">
          <Card>
            <CardContent className="p-5 space-y-5">
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Contract Reminder Intervals</p>
              {[
                { key: "contractSigOverdueDays", label: "Signature Overdue Reminder", hint: "Days after sending before overdue warning" },
                { key: "contractRenewalWarningDays", label: "Renewal Warning", hint: "Days before contract end to warn of upcoming renewal" },
                { key: "contractExpiryWarningDays", label: "Expiry Warning", hint: "Days before expiry to send expiry warning" },
                { key: "contractRenegotiationWarningDays", label: "Renegotiation Warning", hint: "Days before renegotiation deadline to send alert" },
              ].map(({ key, label, hint }) => (
                <div key={key} className="flex items-center justify-between gap-4">
                  <div className="flex-1">
                    <p className="text-sm font-medium">{label}</p>
                    <p className="text-xs text-muted-foreground">{hint}</p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Input type="number" min={1} max={365} className="w-20 text-center"
                      value={wfForm[key] ?? 7} onChange={e => updWf(key, parseInt(e.target.value) || 1)}
                      data-testid={`input-${key}`} />
                    <span className="text-xs text-muted-foreground w-8">days</span>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-5 space-y-5">
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Invoice Reminder Intervals</p>
              {[
                { key: "invoiceDueReminderDays", label: "Due Date Reminder", hint: "Days before due date to send reminder" },
                { key: "invoiceOverdueReminderDays", label: "Overdue Escalation", hint: "Days after due date before overdue escalation" },
              ].map(({ key, label, hint }) => (
                <div key={key} className="flex items-center justify-between gap-4">
                  <div className="flex-1">
                    <p className="text-sm font-medium">{label}</p>
                    <p className="text-xs text-muted-foreground">{hint}</p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Input type="number" min={1} max={365} className="w-20 text-center"
                      value={wfForm[key] ?? 3} onChange={e => updWf(key, parseInt(e.target.value) || 1)}
                      data-testid={`input-${key}`} />
                    <span className="text-xs text-muted-foreground w-8">days</span>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      )}

      {/* ── NOTIFICATIONS TAB ── */}
      {settingsTab === "notifications" && (
        <div className="space-y-3">
          {(!emailConfigured || !smsConfigured) && (
            <div className="flex items-start gap-2 p-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-lg text-xs">
              <AlertCircle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-medium text-amber-800 dark:text-amber-300">Some notification channels are unavailable</p>
                <p className="text-amber-700 dark:text-amber-400 mt-0.5">
                  {!emailConfigured && <span>Email (SMTP) is not configured — toggles disabled. </span>}
                  {!smsConfigured && <span>SMS (Twilio) is not configured — toggles disabled. </span>}
                  Contact your platform administrator to enable these channels.
                </p>
              </div>
            </div>
          )}
          <div className="grid grid-cols-[1fr_auto_auto_auto] items-center gap-2 px-3 py-1 border-b text-xs font-semibold text-muted-foreground uppercase">
            <span>Event</span>
            <span className="w-14 text-center">In-App</span>
            <span className="w-14 text-center">
              Email {!emailConfigured && <span className="text-amber-500">⚠</span>}
            </span>
            <span className="w-14 text-center">
              SMS {!smsConfigured && <span className="text-amber-500">⚠</span>}
            </span>
          </div>
          {NOTIFICATION_EVENTS.map(ev => {
            const rule = notifRules[ev.key] || { inApp: true, email: false, sms: false };
            return (
              <div key={ev.key} className="grid grid-cols-[1fr_auto_auto_auto] items-center gap-2 px-3 py-2 border rounded-lg" data-testid={`row-notif-${ev.key}`}>
                <div>
                  <p className="text-sm font-medium">{ev.label}</p>
                  <p className="text-xs text-muted-foreground">{ev.desc}</p>
                </div>
                {(["inApp","email","sms"] as const).map(ch => {
                  const providerAvailable = ch === "email" ? emailConfigured : ch === "sms" ? smsConfigured : true;
                  const isOn = rule[ch] && providerAvailable;
                  return (
                    <div key={ch} className="w-14 flex justify-center" title={!providerAvailable ? `${ch === "email" ? "SMTP" : "SMS"} not configured` : undefined}>
                      <button onClick={() => providerAvailable && toggleNotif(ev.key, ch)}
                        disabled={!providerAvailable}
                        className={cn("h-5 w-9 rounded-full transition-colors",
                          !providerAvailable ? "opacity-30 cursor-not-allowed bg-muted-foreground/20" :
                          isOn ? "bg-primary" : "bg-muted-foreground/30")}
                        data-testid={`toggle-notif-${ev.key}-${ch}`}>
                        <span className={cn("block h-4 w-4 rounded-full bg-white shadow mx-auto transition-transform",
                          isOn ? "translate-x-2" : "-translate-x-2")} />
                      </button>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}

      {/* ── PERMISSIONS TAB ── */}
      {settingsTab === "permissions" && (
        <div className="space-y-3">
          <p className="text-xs text-muted-foreground">Toggle cells to grant or revoke permissions per role. Changes apply to new sessions.</p>
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse" data-testid="permission-matrix">
              <thead>
                <tr>
                  <th className="text-left py-2 px-3 font-semibold text-muted-foreground border-b w-36">Role</th>
                  {PERMISSION_ACTIONS.map(a => (
                    <th key={a.key} className="py-2 px-1 font-medium text-muted-foreground border-b text-center" style={{ minWidth: 70 }}>
                      <span className="block leading-tight">{a.label}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {PERMISSION_ROLES.map(role => (
                  <tr key={role} className="border-b hover:bg-muted/30">
                    <td className="py-2 px-3 font-medium capitalize">{role.replace(/_/g, " ")}</td>
                    {PERMISSION_ACTIONS.map(action => {
                      const allowed = matrix[role]?.[action.key] ?? false;
                      return (
                        <td key={action.key} className="py-2 px-1 text-center">
                          <button onClick={() => toggleMatrix(role, action.key)}
                            className={cn("h-6 w-6 rounded mx-auto flex items-center justify-center transition-colors",
                              allowed ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-muted/80")}
                            data-testid={`perm-${role}-${action.key}`}>
                            {allowed ? <CheckSquare className="h-3.5 w-3.5" /> : <span className="h-3 w-3 rounded-sm border border-current" />}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── RETENTION TAB ── */}
      {settingsTab === "retention" && (
        <div className="space-y-5">
          <div className="rounded-lg border border-amber-200 bg-amber-50 dark:bg-amber-950/20 p-3 text-xs text-amber-800 dark:text-amber-200" data-testid="retention-warning">
            <strong>Warning:</strong> Deleting records may affect compliance, tax records, audit defense, and contractor dispute history. Archiving is recommended instead of deletion.
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            {[
              { label: "Draft Proposals", key: "draftProposalRetentionDays" },
              { label: "Rejected Proposals", key: "rejectedProposalRetentionDays" },
              { label: "Draft Contracts", key: "draftContractRetentionDays" },
              { label: "Rejected Contracts", key: "rejectedContractRetentionDays" },
              { label: "Draft Invoices", key: "draftInvoiceRetentionDays" },
              { label: "Rejected Invoices", key: "rejectedInvoiceRetentionDays" },
              { label: "Final Business Documents", key: "finalBusinessDocumentRetentionDays" },
              { label: "Audit Logs", key: "auditLogRetentionDays" },
            ].map(({ label, key }) => (
              <div key={key}>
                <Label className="text-xs">{label} — retention days</Label>
                <Input
                  type="number" min="0"
                  value={retForm[key] ?? ""}
                  placeholder="e.g. 365"
                  onChange={e => { setRetForm(f => ({ ...f, [key]: e.target.value === "" ? "" : parseInt(e.target.value) })); setRetDirty(true); }}
                  className="h-8 mt-1"
                  data-testid={`input-retention-${key}`}
                />
              </div>
            ))}
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between p-3 border rounded-lg">
              <div>
                <p className="text-sm font-medium">Auto-Archive</p>
                <p className="text-xs text-muted-foreground">Automatically move expired drafts/rejected items to archive</p>
              </div>
              <button
                onClick={() => { setRetForm(f => ({ ...f, autoArchiveEnabled: !f.autoArchiveEnabled })); setRetDirty(true); }}
                className={cn("relative inline-flex h-5 w-9 rounded-full transition-colors", retForm.autoArchiveEnabled ? "bg-primary" : "bg-muted-foreground/30")}
                data-testid="toggle-auto-archive"
              >
                <span className={cn("inline-block h-4 w-4 rounded-full bg-white shadow transition-transform mt-0.5", retForm.autoArchiveEnabled ? "translate-x-4" : "translate-x-0.5")} />
              </button>
            </div>
            <div className="flex items-center justify-between p-3 border rounded-lg border-red-200">
              <div>
                <p className="text-sm font-medium text-red-700 dark:text-red-400">Auto-Delete</p>
                <p className="text-xs text-muted-foreground">Permanently delete after policy period — cannot be undone</p>
              </div>
              <button
                onClick={() => { setRetForm(f => ({ ...f, autoDeleteEnabled: !f.autoDeleteEnabled })); setRetDirty(true); }}
                className={cn("relative inline-flex h-5 w-9 rounded-full transition-colors", retForm.autoDeleteEnabled ? "bg-destructive" : "bg-muted-foreground/30")}
                data-testid="toggle-auto-delete"
              >
                <span className={cn("inline-block h-4 w-4 rounded-full bg-white shadow transition-transform mt-0.5", retForm.autoDeleteEnabled ? "translate-x-4" : "translate-x-0.5")} />
              </button>
            </div>
          </div>

          <div className="flex items-center gap-3 pt-2 border-t">
            <Button onClick={() => saveRetentionMutation.mutate()} disabled={saveRetentionMutation.isPending || !retDirty} data-testid="btn-save-retention">
              {saveRetentionMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
              Save Policy
            </Button>
            <Button variant="outline" onClick={() => runRetentionMutation.mutate()} disabled={runRetentionMutation.isPending} data-testid="btn-run-retention-cleanup">
              {runRetentionMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Archive className="h-4 w-4 mr-1" />}
              Run Cleanup Now
            </Button>
          </div>
        </div>
      )}

      {/* ── INVOICE TERMS TAB ── */}
      {settingsTab === "invoice-terms" && (
        <div className="space-y-5">
          <div className="rounded-lg border border-blue-100 bg-blue-50 dark:bg-blue-950/20 p-3 text-xs text-blue-800 dark:text-blue-300" data-testid="terms-disclaimer-banner">
            <strong>Note:</strong> These invoice terms are billing terms only and do not replace a written contract or legal advice.
          </div>

          <div className="space-y-3">
            <p className="text-sm font-medium">Payment Method Options</p>
            {([
              { key: "allowTradeBarter", label: "Allow trade/barter payment", desc: "Accept goods, services, or labor as payment consideration" },
              { key: "allowRentCredit", label: "Allow rent credit payment", desc: "Accept rent credit or housing accommodation as payment" },
              { key: "requireWrittenApprovalNonCash", label: "Require written approval for non-cash payment", desc: "Non-cash payments must be documented and approved in writing" },
            ] as { key: string; label: string; desc: string }[]).map(({ key, label, desc }) => (
              <div key={key} className="flex items-center justify-between p-3 border rounded-lg">
                <div>
                  <p className="text-sm font-medium">{label}</p>
                  <p className="text-xs text-muted-foreground">{desc}</p>
                </div>
                <button
                  onClick={() => { setTermsForm(f => ({ ...f, [key]: !f[key] })); setTermsDirty(true); }}
                  className={cn("relative inline-flex h-5 w-9 rounded-full transition-colors", termsForm[key] ? "bg-primary" : "bg-muted-foreground/30")}
                  data-testid={`toggle-terms-${key}`}
                >
                  <span className={cn("inline-block h-4 w-4 rounded-full bg-white shadow transition-transform mt-0.5", termsForm[key] ? "translate-x-4" : "translate-x-0.5")} />
                </button>
              </div>
            ))}
          </div>

          <div className="space-y-3">
            <p className="text-sm font-medium">Protection Clauses</p>
            {([
              { key: "requireDocumentationBeforePayment", label: "Require documentation before payment", desc: "Contractor must provide work records and receipts before payment is due" },
              { key: "allowSetoffDefectiveWork", label: "Allow setoff for defective work", desc: "Deduct costs of defects, repairs, or replacement work from amounts owed" },
              { key: "showCaliforniaLateFee", label: "Show California late fee language", desc: "$25 fee (≤$250) / $50 fee (>$250) — California law governs" },
            ] as { key: string; label: string; desc: string }[]).map(({ key, label, desc }) => (
              <div key={key} className="flex items-center justify-between p-3 border rounded-lg">
                <div>
                  <p className="text-sm font-medium">{label}</p>
                  <p className="text-xs text-muted-foreground">{desc}</p>
                </div>
                <button
                  onClick={() => { setTermsForm(f => ({ ...f, [key]: !f[key] })); setTermsDirty(true); }}
                  className={cn("relative inline-flex h-5 w-9 rounded-full transition-colors", termsForm[key] ? "bg-primary" : "bg-muted-foreground/30")}
                  data-testid={`toggle-terms-${key}`}
                >
                  <span className={cn("inline-block h-4 w-4 rounded-full bg-white shadow transition-transform mt-0.5", termsForm[key] ? "translate-x-4" : "translate-x-0.5")} />
                </button>
              </div>
            ))}
          </div>

          <div>
            <Label className="text-sm font-medium">Custom Payment Terms Text</Label>
            <p className="text-xs text-muted-foreground mb-2">Override the default "Net 30" clause on generated invoices</p>
            <Textarea
              value={termsForm.customPaymentTermsText ?? ""}
              onChange={e => { setTermsForm(f => ({ ...f, customPaymentTermsText: e.target.value })); setTermsDirty(true); }}
              placeholder="e.g. Payment due within 15 days of invoice date."
              className="text-sm"
              rows={3}
              data-testid="textarea-custom-payment-terms"
            />
          </div>

          <div>
            <p className="text-sm font-medium mb-2">Terms Preview</p>
            <div className="rounded-lg border bg-muted/20 p-4 space-y-2 text-xs text-muted-foreground max-h-64 overflow-y-auto" data-testid="div-terms-preview">
              {buildInvoiceTermsList(termsForm).map((term, i) => (
                <p key={i}><span className="font-medium text-foreground">{i + 1}. {term.title}:</span> {term.text}</p>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-3 pt-2 border-t">
            <Button onClick={() => saveTermsMutation.mutate()} disabled={saveTermsMutation.isPending || !termsDirty} data-testid="btn-save-invoice-terms">
              {saveTermsMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
              Save Invoice Terms
            </Button>
          </div>
        </div>
      )}

      {/* Template create/edit dialog */}
      <Dialog open={tplDialog.open} onOpenChange={v => !v && setTplDialog({ open: false })}>
        <DialogContent className="max-w-md" data-testid="dialog-template-form">
          <DialogHeader>
            <DialogTitle>{tplDialog.tpl ? "Edit Template" : "Create Template"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div>
              <Label>Template Name</Label>
              <Input value={tplForm.name || ""} onChange={e => setTplForm(f => ({ ...f, name: e.target.value }))} placeholder="e.g. Standard Service Proposal" data-testid="input-tpl-name" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Type</Label>
                <Select value={tplForm.templateType || "proposal"} onValueChange={v => setTplForm(f => ({ ...f, templateType: v }))}>
                  <SelectTrigger data-testid="select-tpl-type"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="proposal">Proposal</SelectItem>
                    <SelectItem value="invoice">Invoice</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Layout</Label>
                <Select value={tplForm.layoutVariant || "standard"} onValueChange={v => setTplForm(f => ({ ...f, layoutVariant: v }))}>
                  <SelectTrigger data-testid="select-tpl-layout"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="standard">Standard</SelectItem>
                    <SelectItem value="minimal">Minimal</SelectItem>
                    <SelectItem value="detailed">Detailed</SelectItem>
                    <SelectItem value="branded">Branded</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div>
              <Label>Industry / Category Tags</Label>
              <p className="text-xs text-muted-foreground mb-2">Select all that apply</p>
              <div className="flex flex-wrap gap-1.5" data-testid="industry-tags-multiselect">
                {["construction","electrical","plumbing","landscaping","hvac","roofing","painting","flooring","consulting","technology","design","marketing","finance","legal","healthcare","retail","food_service","manufacturing","transportation","education","other"].map(tag => {
                  const selected = String(tplForm.industry || "").split(",").map(t => t.trim()).filter(Boolean).includes(tag);
                  return (
                    <button key={tag} type="button"
                      onClick={() => {
                        const current = String(tplForm.industry || "").split(",").map(t => t.trim()).filter(Boolean);
                        const next = selected ? current.filter(t => t !== tag) : [...current, tag];
                        setTplForm(f => ({ ...f, industry: next.join(", ") }));
                      }}
                      className={cn("text-xs px-2.5 py-1 rounded-full border transition-colors", selected ? "bg-primary text-primary-foreground border-primary" : "bg-background text-muted-foreground border-border hover:border-primary/50 hover:text-foreground")}
                      data-testid={`tag-industry-${tag}`}>
                      {tag.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase())}
                    </button>
                  );
                })}
              </div>
            </div>
            <div>
              <Label>Work Type Tags</Label>
              <p className="text-xs text-muted-foreground mb-2">Select the work structures this template supports</p>
              <div className="flex flex-wrap gap-1.5" data-testid="work-type-tags-multiselect">
                {["hourly","fixed_price","milestone","time_and_materials","cost_plus","retainer","trade","subscription","project_based","ongoing"].map(tag => {
                  const selected = String(tplForm.workTypeTags || "").split(",").map(t => t.trim()).filter(Boolean).includes(tag);
                  return (
                    <button key={tag} type="button"
                      onClick={() => {
                        const current = String(tplForm.workTypeTags || "").split(",").map(t => t.trim()).filter(Boolean);
                        const next = selected ? current.filter(t => t !== tag) : [...current, tag];
                        setTplForm(f => ({ ...f, workTypeTags: next.join(", ") }));
                      }}
                      className={cn("text-xs px-2.5 py-1 rounded-full border transition-colors", selected ? "bg-primary text-primary-foreground border-primary" : "bg-background text-muted-foreground border-border hover:border-primary/50 hover:text-foreground")}
                      data-testid={`tag-worktype-${tag}`}>
                      {tag.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase())}
                    </button>
                  );
                })}
              </div>
            </div>
            <div>
              <Label>Description</Label>
              <Textarea value={tplForm.description || ""} onChange={e => setTplForm(f => ({ ...f, description: e.target.value }))} rows={2} data-testid="textarea-tpl-desc" />
            </div>
            <div className="flex items-center justify-between">
              <Label>Active</Label>
              <button onClick={() => setTplForm(f => ({ ...f, isActive: !f.isActive }))}
                className={cn("relative inline-flex h-5 w-9 rounded-full transition-colors", tplForm.isActive !== false ? "bg-primary" : "bg-muted-foreground/30")}
                data-testid="toggle-tpl-active">
                <span className={cn("inline-block h-4 w-4 rounded-full bg-white shadow transition-transform mt-0.5",
                  tplForm.isActive !== false ? "translate-x-4" : "translate-x-0.5")} />
              </button>
            </div>
            <div className="flex items-center justify-between">
              <Label>Set as Default</Label>
              <button onClick={() => setTplForm(f => ({ ...f, isDefault: !f.isDefault }))}
                className={cn("relative inline-flex h-5 w-9 rounded-full transition-colors", tplForm.isDefault ? "bg-primary" : "bg-muted-foreground/30")}
                data-testid="toggle-tpl-default">
                <span className={cn("inline-block h-4 w-4 rounded-full bg-white shadow transition-transform mt-0.5",
                  tplForm.isDefault ? "translate-x-4" : "translate-x-0.5")} />
              </button>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTplDialog({ open: false })}>Cancel</Button>
            <Button onClick={() => tplDialog.tpl ? updateTplMutation.mutate() : createTplMutation.mutate()}
              disabled={createTplMutation.isPending || updateTplMutation.isPending} data-testid="btn-save-template">
              {(createTplMutation.isPending || updateTplMutation.isPending) ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
              {tplDialog.tpl ? "Save Changes" : "Create Template"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

function TradeSection() {
  const [companyId, setCompanyId] = useState("");
  const { data: companies = [] } = useQuery<any[]>({ queryKey: ["/api/companies"] });
  const { data: transactions = [], isLoading } = useQuery<any[]>({
    queryKey: ["/api/trade-transactions", companyId],
    queryFn: () =>
      fetch(`/api/trade-transactions?companyId=${companyId}`, { credentials: "include" }).then(r => r.json()),
    enabled: !!companyId,
  });

  function fmtV(v: any) { return `$${parseFloat(String(v || 0)).toFixed(2)}`; }
  function statusVariant(s: string): "default" | "secondary" | "destructive" | "outline" {
    if (s === "approved" || s === "completed") return "default";
    if (s === "rejected" || s === "cancelled") return "destructive";
    if (s === "pending_review") return "secondary";
    return "outline";
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">Non-cash and barter arrangements tracked for compliance and 1099 reporting.</p>
        <div className="flex items-center gap-2 shrink-0">
          <Select value={companyId} onValueChange={setCompanyId}>
            <SelectTrigger className="h-8 w-44" data-testid="select-trade-company"><SelectValue placeholder="Select company…" /></SelectTrigger>
            <SelectContent>{companies.map((c: any) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
          </Select>
          <Button asChild variant="outline" size="sm">
            <a href="/app/trade-compensation" data-testid="link-open-trade-comp">
              Full View <ExternalLink className="h-3.5 w-3.5 ml-1" />
            </a>
          </Button>
        </div>
      </div>

      {!companyId ? (
        <Card><CardContent className="py-10 text-center text-muted-foreground text-sm">Select a company above to view its trade transactions.</CardContent></Card>
      ) : isLoading ? (
        <div className="space-y-2">{[...Array(3)].map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
      ) : transactions.length === 0 ? (
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">
          No trade transactions yet.{" "}
          <a href="/app/trade-compensation" className="text-primary underline">Create one in Trade Compensation.</a>
        </CardContent></Card>
      ) : (
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Title</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Counterparty</TableHead>
                <TableHead>Value</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {transactions.map((tx: any) => (
                <TableRow key={tx.id} data-testid={`row-trade-tx-${tx.id}`}>
                  <TableCell className="font-medium">{tx.title}</TableCell>
                  <TableCell className="capitalize">{(tx.transaction_type || tx.transactionType || "").replace(/_/g, " ")}</TableCell>
                  <TableCell>{tx.counterparty_name ?? tx.counterpartyName}</TableCell>
                  <TableCell>{fmtV(tx.fair_market_value ?? tx.fairMarketValue)}</TableCell>
                  <TableCell><Badge variant={statusVariant(tx.status)} className="capitalize">{(tx.status || "").replace(/_/g, " ")}</Badge></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  );
}

// ─── Onboarding Section ───────────────────────────────────────────────────────
const ONBOARDING_STATUS_CONFIG: Record<string, { label: string; color: string }> = {
  draft:     { label: "Draft",     color: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300" },
  invited:   { label: "Invited",   color: "bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300" },
  started:   { label: "In Progress", color: "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-400" },
  submitted: { label: "Submitted", color: "bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300" },
  approved:  { label: "Approved",  color: "bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-400" },
  rejected:  { label: "Rejected",  color: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-400" },
};

function OnboardingBadge({ status }: { status: string }) {
  const cfg = ONBOARDING_STATUS_CONFIG[status] ?? { label: status, color: "bg-slate-100 text-slate-700" };
  return <span className={cn("inline-flex items-center px-2 py-0.5 rounded text-xs font-medium", cfg.color)}>{cfg.label}</span>;
}

function OnboardingSection({ isAdmin }: { isAdmin: boolean }) {
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [createOpen, setCreateOpen] = useState(false);
  // New Onboarding always starts a NEW contractor: name, email, phone, company and
  // contractor type. The agreement and W-9 go out through Documenso; the number and
  // PIN are issued when the onboarding is approved.
  const emptyFull = { firstName: "", lastName: "", email: "", phone: "", companyId: "", contractorKind: "" };
  const [fullForm, setFullForm] = useState(emptyFull);
  const [fullError, setFullError] = useState<string | null>(null);
  const [fullExisting, setFullExisting] = useState<ExistingWorkerSummary | null>(null);

  // Which company's onboardings to list. "" = the server's default (the admin's own company).
  // An administrator with no company of their own (platform administrator) must pick one,
  // and one with several can switch: the list is never silently empty.
  const [listCompanyId, setListCompanyId] = useState("");
  const { data: onboardings = [], isLoading, error: onboardingsError } = useQuery<any[]>({
    queryKey: ["/api/worker-onboarding", listCompanyId],
    enabled: isAdmin,
    queryFn: async () => {
      const qs = listCompanyId ? `?companyId=${encodeURIComponent(listCompanyId)}` : "";
      const res = await fetch(`/api/worker-onboarding${qs}`, { credentials: "include" });
      if (!res.ok) throw Object.assign(new Error(`${res.status}`), { status: res.status });
      return res.json();
    },
    retry: false,
    select: (d: any) => snakeToCamel(Array.isArray(d) ? d : []),
    refetchInterval: 30000,
  });

  const { isDemo } = useTrial();
  const {
    data: onboardingCompanies = [], isSuccess: onboardingCompaniesLoaded, isError: onboardingCompaniesFailed,
  } = useQuery<{ id: string; name: string; hasAddress: boolean }[]>({
    queryKey: ["/api/contractor-onboarding/companies"],
    enabled: isAdmin,
    retry: false,
    select: (d: any) => (Array.isArray(d) ? d : []).filter((c: any) => typeof c?.id === "string" && c.id.length > 0),
  });
  const selectedCompany = onboardingCompanies.find((c) => c.id === fullForm.companyId);
  // No default company (the server answered 400): show the first company this admin can onboard for.
  useEffect(() => {
    if (!listCompanyId && (onboardingsError as any)?.status === 400 && onboardingCompanies.length > 0) setListCompanyId(onboardingCompanies[0].id);
  }, [listCompanyId, onboardingsError, onboardingCompanies]);
  const [fullResult, setFullResult] = useState<null | {
    companyId: string;
    documents: Record<"w9" | "contractor_agreement", { outcome: string; code?: string; message?: string }>;
    invite: { outcome: string; message?: string } | null;
  }>(null);
  // One eligible company: choose it. Several: the administrator picks. The server
  // re-checks the choice on create either way.
  useEffect(() => {
    if (!createOpen || !onboardingCompaniesLoaded) return;
    if (onboardingCompanies.length === 1 && fullForm.companyId !== onboardingCompanies[0].id) {
      setFullForm((f) => ({ ...f, companyId: onboardingCompanies[0].id }));
    } else if (fullForm.companyId && !onboardingCompanies.some((c) => c.id === fullForm.companyId)) {
      setFullForm((f) => ({ ...f, companyId: "" }));
    }
  }, [createOpen, onboardingCompaniesLoaded, onboardingCompanies, fullForm.companyId]);

  const fullMutation = useMutation({
    onMutate: () => { setFullExisting(null); setFullError(null); },
    mutationFn: async (body: typeof emptyFull) => {
      const res = await fetch("/api/contractor-onboarding/full", {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json", "x-csrf-token": getCsrfToken() ?? "" },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 409 && json?.code === "duplicate_email" && json?.existingWorker) {
        setFullExisting(json.existingWorker);
        throw new Error("");
      }
      if (!res.ok) {
        // Not ready: nothing was created; say why for each document.
        const docs = json?.code === "documents_not_ready" && json?.documents ? json.documents : null;
        const reasons = docs
          ? (["w9", "contractor_agreement"] as const).filter((k) => docs[k] && !docs[k].ready)
              .map((k) => `${k === "w9" ? "W-9" : "Agreement"}: ${docs[k].message}`)
          : [];
        throw new Error(docs
          ? `The W-9 and agreement can't be sent for this company yet, so the contractor was not added. ${reasons.join(" ")}`
          : json?.message || "Could not create the onboarding.");
      }
      return json as {
        employeeNumber: string | null; companyId: string;
        documents: Record<"w9" | "contractor_agreement", { outcome: string; code?: string; message?: string }>;
        invite: { outcome: string; message?: string } | null;
      };
    },
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ["/api/worker-onboarding"] });
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-onboarding"] });
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-onboarding/esign-state"] });
      // Only a confirmed send counts as sent; "being created" is not delivered yet.
      const sent = (d?: { outcome: string }) => !!d && (d.outcome === "sent" || d.outcome === "already_sent");
      const allSent = sent(r.documents.w9) && sent(r.documents.contractor_agreement) && (!r.invite || sent(r.invite));
      setFullForm(emptyFull);
      setFullError(null);
      if (allSent) {
        toast({ title: "Contractor added", description: "The W-9 went to the contractor, and the agreement went to you to sign first. You'll get a notification when they finish; approving issues their contractor number and PIN." });
        setCreateOpen(false);
        return;
      }
      // Something did not go out: keep the result on screen (it is also stored and shown on Contractor Onboarding).
      setFullResult({ companyId: r.companyId, documents: r.documents, invite: r.invite });
    },
    onError: (e: Error) => setFullError(e.message || null),
  });



  const filtered = onboardings
    .filter(o => {
      const name = `${o.firstName || ""} ${o.lastName || ""}`.toLowerCase();
      const matchSearch = !search || name.includes(search.toLowerCase()) || o.packageKey?.toLowerCase().includes(search.toLowerCase());
      const matchStatus = statusFilter === "all" || o.status === statusFilter;
      const matchType = typeFilter === "all" || o.workerType === typeFilter;
      return matchSearch && matchStatus && matchType;
    });

  const summaryByStatus = Object.fromEntries(
    Object.keys(ONBOARDING_STATUS_CONFIG).map(k => [k, onboardings.filter(o => o.status === k).length])
  );

  if (!isAdmin) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center text-muted-foreground space-y-3">
        <UserCheck className="h-12 w-12 opacity-25" />
        <p className="font-medium text-base">Your Onboarding</p>
        <p className="text-sm max-w-sm">Your onboarding packet and required steps are managed by your administrator. Please contact them for access or status updates.</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Summary cards */}
      {!isLoading && onboardings.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
          {Object.entries(ONBOARDING_STATUS_CONFIG).map(([key, cfg]) => (
            <button
              key={key}
              onClick={() => setStatusFilter(statusFilter === key ? "all" : key)}
              className={cn(
                "border rounded-lg p-3 text-center transition-colors cursor-pointer",
                statusFilter === key ? "border-primary bg-primary/5" : "hover:bg-muted/30"
              )}
              data-testid={`btn-onboarding-filter-${key}`}
            >
              <div className="text-lg font-bold">{summaryByStatus[key] || 0}</div>
              <div className="text-xs text-muted-foreground">{cfg.label}</div>
            </button>
          ))}
        </div>
      )}

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        {onboardingCompanies.length > 1 && (
          <Select value={listCompanyId || undefined} onValueChange={setListCompanyId}>
            <SelectTrigger className="h-8 w-48" data-testid="select-onboarding-list-company"><SelectValue placeholder="Your company" /></SelectTrigger>
            <SelectContent>
              {onboardingCompanies.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
        <Input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Search by name or package..."
          className="h-8 max-w-xs flex-1 min-w-[160px]"
          data-testid="input-search-onboarding"
        />
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="h-8 w-36" data-testid="select-onboarding-status"><SelectValue placeholder="All Status" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            {Object.entries(ONBOARDING_STATUS_CONFIG).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={typeFilter} onValueChange={setTypeFilter}>
          <SelectTrigger className="h-8 w-36" data-testid="select-onboarding-type"><SelectValue placeholder="All Types" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Types</SelectItem>
            <SelectItem value="contractor">Contractor</SelectItem>
            <SelectItem value="employee">Employee</SelectItem>
          </SelectContent>
        </Select>
        <Button size="sm" className="h-8 ml-auto gap-1.5" onClick={() => setCreateOpen(true)} data-testid="btn-new-onboarding">
          <UserPlus className="h-3.5 w-3.5" /> New Onboarding
        </Button>
      </div>

      {/* List */}
      {isLoading ? (
        <div className="flex items-center justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-16 text-muted-foreground border border-dashed rounded-lg">
          <ClipboardList className="h-10 w-10 mx-auto mb-3 opacity-30" />
          <p className="font-medium">{onboardings.length === 0 ? "No onboarding records yet" : "No records match your filter"}</p>
          {onboardings.length === 0 && (
            <Button className="mt-4" size="sm" onClick={() => setCreateOpen(true)} data-testid="btn-first-onboarding">
              <UserPlus className="h-4 w-4 mr-1" /> Create First Onboarding
            </Button>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((o: any) => (
            <div key={o.id} className="border rounded-lg p-4 hover:bg-muted/30 transition-colors" data-testid={`row-onboarding-${o.id}`}>
              <div className="flex items-start justify-between gap-4">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="font-medium text-sm">
                      {o.firstName && o.lastName ? `${o.firstName} ${o.lastName}` : o.workerId || "Unknown Worker"}
                    </p>
                    <OnboardingBadge status={o.status} />
                    <span className="text-xs bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 px-1.5 py-0.5 rounded capitalize">
                      {o.workerType || "contractor"}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 mt-1 text-xs text-muted-foreground flex-wrap">
                    <span>Package: <span className="font-medium text-foreground">{o.packageKey || "standard"}</span></span>
                    {o.completionPercent != null && (
                      <>
                        <span>·</span>
                        <span className="flex items-center gap-1">
                          <div className="w-16 h-1.5 bg-muted rounded-full overflow-hidden">
                            <div className="h-full bg-primary rounded-full" style={{ width: `${o.completionPercent}%` }} />
                          </div>
                          {o.completionPercent}%
                        </span>
                      </>
                    )}
                    {o.startedAt && <><span>·</span><span>Started {new Date(o.startedAt).toLocaleDateString()}</span></>}
                    {o.submittedAt && <><span>·</span><span>Submitted {new Date(o.submittedAt).toLocaleDateString()}</span></>}
                    {o.approvedAt && <><span>·</span><span className="text-green-600">Approved {new Date(o.approvedAt).toLocaleDateString()}</span></>}
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {o.status === "submitted" && (
                    <span className="text-xs bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400 px-2 py-0.5 rounded font-medium">
                      Awaiting Review
                    </span>
                  )}
                  <ChevronRight className="h-4 w-4 text-muted-foreground" />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Create Dialog */}
      <Dialog open={createOpen} onOpenChange={(v) => { setCreateOpen(v); if (!v) setFullResult(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{fullResult ? "Contractor added — not everything was sent" : "New Contractor Onboarding"}</DialogTitle>
          </DialogHeader>
          {fullResult ? (
            <div className="space-y-3 py-2 text-sm" data-testid="panel-full-result">
              <p className="text-muted-foreground">The contractor record was created and kept. What happened to each item:</p>
              <ul className="space-y-2">
                {([["w9", "W-9"], ["contractor_agreement", "Agreement"]] as const).map(([k, label]) => {
                  const d = fullResult.documents[k];
                  const ok = d?.outcome === "sent" || d?.outcome === "already_sent";
                  return (
                    <li key={k} data-testid={`text-full-result-${k}`} data-outcome={d?.outcome}>
                      <span className="font-medium">{label}: </span>
                      {ok ? "Sent through Documenso." : d?.outcome === "in_progress" ? "Being created in Documenso — check its status on Contractor Onboarding."
                        : <span className="text-destructive">{d?.message ?? "Not sent."}{d?.code ? ` (${d.code})` : ""}</span>}
                    </li>
                  );
                })}
                {fullResult.invite && (
                  <li data-testid="text-full-result-invite">
                    <span className="font-medium">Account invitation: </span>
                    {fullResult.invite.outcome === "not_sent" ? <span className="text-destructive">{fullResult.invite.message ?? "Not sent."}</span> : "Sent."}
                  </li>
                )}
              </ul>
              <p className="text-muted-foreground">
                Each item's status stays on <a className="underline" href="/app/contractor-hub/onboarding" data-testid="link-full-result-onboarding">Contractor Onboarding</a>,
                where you can send it again without creating a second contractor.
              </p>
            </div>
          ) : (
          <div className="space-y-4 py-2">
            <div className="space-y-3" data-testid="form-full-contractor">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label htmlFor="full-first-name" className="text-xs mb-1.5 block">First name</Label>
                    <Input id="full-first-name" autoComplete="off" value={fullForm.firstName} maxLength={100}
                      onChange={(e) => setFullForm((f) => ({ ...f, firstName: e.target.value }))} data-testid="input-full-first-name" />
                  </div>
                  <div>
                    <Label htmlFor="full-last-name" className="text-xs mb-1.5 block">Last name</Label>
                    <Input id="full-last-name" autoComplete="off" value={fullForm.lastName} maxLength={100}
                      onChange={(e) => setFullForm((f) => ({ ...f, lastName: e.target.value }))} data-testid="input-full-last-name" />
                  </div>
                </div>
                <div>
                  <Label htmlFor="full-email" className="text-xs mb-1.5 block">Email</Label>
                  <Input id="full-email" type="email" autoComplete="off" value={fullForm.email} maxLength={254}
                    onChange={(e) => setFullForm((f) => ({ ...f, email: e.target.value }))} data-testid="input-full-email" />
                </div>
                <div>
                  <Label htmlFor="full-phone" className="text-xs mb-1.5 block">Phone</Label>
                  <Input id="full-phone" type="tel" autoComplete="off" value={fullForm.phone} maxLength={32} placeholder="(555) 555-0100"
                    onChange={(e) => setFullForm((f) => ({ ...f, phone: e.target.value }))} data-testid="input-full-phone" />
                </div>
                <div>
                  <Label className="text-xs mb-1.5 block">Company</Label>
                  <Select value={fullForm.companyId || undefined} onValueChange={(v) => setFullForm((f) => ({ ...f, companyId: v }))}>
                    <SelectTrigger data-testid="select-full-company"><SelectValue placeholder="Select a company..." /></SelectTrigger>
                    <SelectContent>
                      {onboardingCompanies.map((c) => (
                        <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {onboardingCompaniesFailed && (
                    <p className="text-xs text-amber-600 mt-1" data-testid="text-onboarding-companies-forbidden">
                      Only a company administrator, owner or HR administrator can start a contractor onboarding. Ask one of them to add the contractor.
                    </p>
                  )}
                  {onboardingCompaniesLoaded && onboardingCompanies.length === 0 && isDemo && (
                    <p className="text-xs text-amber-600 mt-1" data-testid="text-demo-onboarding-disabled">
                      Demo companies can't start a contractor onboarding: it would email a real W-9, agreement and account invitation.
                    </p>
                  )}
                  {onboardingCompaniesLoaded && onboardingCompanies.length === 0 && !isDemo && (
                    <p className="text-xs text-amber-600 mt-1" data-testid="text-no-onboarding-companies">
                      Your account doesn't administer any company yet, so there is nothing to choose. Ask a company owner or a platform administrator to give you admin access to the company.
                    </p>
                  )}
                  {selectedCompany && !selectedCompany.hasAddress && (
                    <p className="text-xs text-amber-600 mt-1" data-testid="text-company-address-missing">
                      This company has no address on file, so the W-9 requester box will show the name only.
                    </p>
                  )}
                </div>
                <div>
                  <Label className="text-xs mb-1.5 block">Contractor type</Label>
                  <Select value={fullForm.contractorKind || undefined} onValueChange={(v) => setFullForm((f) => ({ ...f, contractorKind: v }))}>
                    <SelectTrigger data-testid="select-full-contractor-type"><SelectValue placeholder="Select a type..." /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="hourly" data-testid="option-contractor-type-hourly">Hourly contractor (paid from approved hours)</SelectItem>
                      <SelectItem value="invoice" data-testid="option-contractor-type-invoice">Invoice contractor (paid by invoice)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <p className="text-xs text-muted-foreground">
                  Creating this sends the independent contractor agreement to you to sign first, then to the contractor, and
                  sends the W-9 to the contractor with the company name and address filled in. The contractor also gets an
                  account invitation to upload a government-issued ID. When they finish you get a notification; approving
                  issues their contractor number and PIN and emails their sign-in details.
                </p>
                {fullError && <p className="text-xs text-destructive" role="alert" data-testid="text-full-error">{fullError}</p>}
                {fullExisting && <ExistingWorkerNotice worker={fullExisting} onDismiss={() => setFullExisting(null)} />}
            </div>
          </div>
          )}
          <DialogFooter>
            {fullResult ? (
              <Button onClick={() => { setCreateOpen(false); setFullResult(null); }} data-testid="btn-full-result-close">Close</Button>
            ) : (<>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button
              disabled={fullMutation.isPending || !fullForm.firstName.trim() || !fullForm.lastName.trim() || !fullForm.email.trim()
                || !fullForm.phone.trim() || !fullForm.companyId || !fullForm.contractorKind}
              onClick={() => fullMutation.mutate(fullForm)}
              data-testid="btn-confirm-create-onboarding"
            >
              {fullMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Create Onboarding
            </Button>
            </>)}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

const NAV_ITEMS: { id: HubSection; label: string; icon: React.FC<{ className?: string }> }[] = [
  { id: "dashboard", label: "Overview", icon: LayoutDashboard },
  { id: "jobs", label: "Jobs", icon: Briefcase },
  { id: "proposals", label: "Proposals", icon: FileText },
  { id: "contracts", label: "Contracts", icon: FileSignature },
  { id: "invoices", label: "Invoices", icon: Receipt },
  { id: "documents", label: "Working Documents", icon: FolderOpen },
  { id: "signatures", label: "Documents & Signatures", icon: FileCheck },
  { id: "onboarding", label: "Onboarding", icon: UserPlus },
  { id: "payments", label: "Payments", icon: CreditCard },
  { id: "messages", label: "Messages", icon: MessageSquare },
  { id: "branding", label: "Profile & Branding", icon: Palette },
  { id: "settings", label: "Settings", icon: Settings },
  { id: "trade", label: "Trade Comp", icon: ArrowLeftRight },
];

/** What approving did: the contract exists, and was either sent or needs something first. */
function approvalToast(data: any): { title: string; description?: string } {
  const phase = data?.contractPhase;
  return phase?.sent ? { title: "Approved. Contract sent for signature" } : { title: "Approved. Contract created", description: phase?.message };
}

export default function ContractorHubPage() {
  const { toast } = useToast();
  const initialSection = (() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const s = params.get("section") as HubSection | null;
      const valid: HubSection[] = ["dashboard","jobs","proposals","contracts","invoices","documents","signatures","onboarding","payments","messages","branding","settings","trade"];
      return (s && valid.includes(s)) ? s : "dashboard";
    } catch { return "dashboard"; }
  })();
  const [section, setSection] = useState<HubSection>(initialSection);

  // Keep section in sync with the URL — covers sidebar ?section= navigation and browser back/forward.
  // We cannot use wouter's [location] as the dependency because wouter only tracks the pathname;
  // same-pathname query-param changes (e.g. sidebar going from ?section=proposals to ?section=contracts)
  // never change the wouter location value so the effect would never re-fire.
  useEffect(() => {
    const VALID_SECTIONS: HubSection[] = ["dashboard","jobs","proposals","contracts","invoices","documents","signatures","onboarding","payments","messages","branding","settings","trade"];
    const syncSection = () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const s = params.get("section") as HubSection | null;
        if (s && VALID_SECTIONS.includes(s)) setSection(s);
        else if (!s) setSection("dashboard");
      } catch {}
    };
    syncSection();
    // Patch pushState so same-pathname query-param changes are caught (wouter uses pushState for sidebar nav).
    const origPush = window.history.pushState;
    window.history.pushState = function (this: History, ...args: Parameters<typeof origPush>) {
      origPush.apply(this, args);
      syncSection();
    };
    // popstate covers browser back / forward buttons.
    window.addEventListener("popstate", syncSection);
    return () => {
      window.removeEventListener("popstate", syncSection);
      window.history.pushState = origPush;
    };
  }, []); // run once on mount; listeners handle all subsequent URL changes

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [companyFilter, setCompanyFilter] = useState("all");
  const [sortBy, setSortBy] = useState("date_desc");
  const [selectedProposal, setSelectedProposal] = useState<Proposal | null>(null);
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);
  const [voidInvoiceTarget, setVoidInvoiceTarget] = useState<Invoice | null>(null);
  const [voidInvoiceReason, setVoidInvoiceReason] = useState("");
  const [voidInvoicePending, setVoidInvoicePending] = useState(false);
  const [dupInvoiceTarget, setDupInvoiceTarget] = useState<Invoice | null>(null);
  const [dupOriginalId, setDupOriginalId] = useState("");
  const [dupReason, setDupReason] = useState("");
  const [dupConfirmed, setDupConfirmed] = useState(false);
  const [dupPending, setDupPending] = useState(false);
  const [restoreInvoiceTarget, setRestoreInvoiceTarget] = useState<Invoice | null>(null);
  const [restoreInvoiceReason, setRestoreInvoiceReason] = useState("");
  const [restoreInvoicePending, setRestoreInvoicePending] = useState(false);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [editingProposal, setEditingProposal] = useState<Proposal | null>(null);
  const [newProposal, setNewProposal] = useState(false);
  const [proposalLifecycleGroup, setProposalLifecycleGroup] = useState<'active' | 'archived' | 'all'>('active');
  const [showInvoiceCompleted, setShowInvoiceCompleted] = useState(false);
  const { data: user } = useQuery<any>({ queryKey: ["/api/auth/me"] });
  const isAdmin = user?.role === "admin" || user?.role === "owner" || user?.role === "manager" || user?.role === "supervisor" ||
    user?.role?.startsWith("tenant_") || user?.role?.startsWith("platform_");

  const { data: proposals = [], isLoading: proposalsLoading, error: proposalsError } = useQuery<Proposal[]>({
    queryKey: ["/api/contractor-proposals", proposalLifecycleGroup],
    queryFn: async () => {
      const r = await fetch(`/api/contractor-proposals?lifecycleGroup=${proposalLifecycleGroup}`, { credentials: "include" });
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body?.message || `Failed to load proposals (HTTP ${r.status})`);
      }
      return r.json();
    },
    select: (data: any) => snakeToCamel(data),
  });

  const { data: invoices = [], isLoading: invoicesLoading } = useQuery<Invoice[]>({
    queryKey: ["/api/contractor-invoices", showInvoiceCompleted],
    queryFn: async () => {
      const qs = showInvoiceCompleted ? "?showCompleted=true" : "";
      const r = await fetch(`/api/contractor-invoices${qs}`, { credentials: "include" });
      return r.ok ? r.json() : [];
    },
    select: (data: any) => snakeToCamel(data),
  });

  const { data: contracts = [] } = useQuery<Contract[]>({
    queryKey: ["/api/contractor-contracts"],
    queryFn: async () => {
      const r = await fetch("/api/contractor-contracts", { credentials: "include" });
      return r.ok ? r.json() : [];
    },
  });

  const { data: hubWfSettings } = useQuery<any>({
    queryKey: ["/api/contractor-workflow-settings"],
    queryFn: async () => {
      const r = await fetch("/api/contractor-workflow-settings", { credentials: "include" });
      return r.ok ? r.json() : {};
    },
  });
  const hubExpiryWarningDays = hubWfSettings?.contractExpiryWarningDays ?? hubWfSettings?.contract_expiry_warning_days ?? 14;

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/contractor-proposals/${id}`),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals"] }); toast({ title: "Deleted" }); },
    onError: (e: any) => toast({ title: e?.message || "Cannot delete", variant: "destructive" }),
  });

  const proposalActionMutation = useMutation({
    mutationFn: async ({ id, action, body }: { id: string; action: string; body?: any }) =>
      (await apiRequest("POST", `/api/contractor-proposals/${id}/${action}`, body || {})).json().catch(() => null),
    onSuccess: (data: any, vars) => {
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals"] });
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-contracts"] });
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-invoices"] });
      toast(vars.action === "accept" ? approvalToast(data) : { title: "Done" });
    },
    onError: (e: any) => toast({ title: e?.message || "Action failed", variant: "destructive" }),
  });

  const [restoreDialogProposal, setRestoreDialogProposal] = useState<Proposal | null>(null);
  const [restoreReason, setRestoreReason] = useState("");
  const [restoreTargetStatus, setRestoreTargetStatus] = useState("revision_requested");
  const restoreMutation = useMutation({
    mutationFn: ({ id, reason, targetStatus }: { id: string; reason: string; targetStatus: string }) =>
      apiRequest("POST", `/api/contractor-proposals/${id}/restore`, { reason, targetStatus }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals"] });
      setRestoreDialogProposal(null);
      setRestoreReason("");
      toast({ title: "Proposal restored to active workspace" });
    },
    onError: (e: any) => toast({ title: (e as any)?.message || "Restore failed", variant: "destructive" }),
  });

  const allCompanies = Array.from(new Set(proposals.map(p => p.companyId).filter(Boolean)))
    .map(id => ({ id, name: (proposals.find(p => p.companyId === id) as any)?.companyName || id }));

  const filteredProposals = proposals
    .filter(p => {
      const matchSearch = !search || p.title?.toLowerCase().includes(search.toLowerCase()) || p.proposalNumber?.toLowerCase().includes(search.toLowerCase());
      const matchStatus = statusFilter === "all" || p.status === statusFilter;
      const matchCompany = companyFilter === "all" || p.companyId === companyFilter;
      return matchSearch && matchStatus && matchCompany;
    })
    .sort((a, b) => {
      if (sortBy === "date_desc") return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      if (sortBy === "date_asc") return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      if (sortBy === "amount_desc") return parseFloat(b.amount || "0") - parseFloat(a.amount || "0");
      if (sortBy === "amount_asc") return parseFloat(a.amount || "0") - parseFloat(b.amount || "0");
      return 0;
    });

  const filteredInvoices = invoices.filter(i => {
    const matchSearch = !search || i.title?.toLowerCase().includes(search.toLowerCase()) || i.invoiceNumber?.toLowerCase().includes(search.toLowerCase()) || i.description?.toLowerCase().includes(search.toLowerCase());
    let matchStatus: boolean;
    if (statusFilter === "all") {
      matchStatus = true;
    } else if (statusFilter === "overdue") {
      matchStatus = !["paid", "voided", "voided_duplicate", "rejected_duplicate", "rejected"].includes(i.status) && !!i.dueDate && new Date(i.dueDate) < new Date();
    } else {
      matchStatus = i.status === statusFilter;
    }
    const matchCompleted = showInvoiceCompleted || statusFilter !== "all" || !["paid"].includes(i.status);
    return matchSearch && matchStatus && matchCompleted;
  });

  function getProposalStatus(proposalId?: string) {
    if (!proposalId) return undefined;
    return proposals.find(p => p.id === proposalId)?.status;
  }

  // Badge counts for nav items
  const pendingProposals = proposals.filter(p => ["submitted", "sent", "viewed"].includes(p.status)).length;
  const overdueInvoices = invoices.filter(i => !["paid", "voided", "voided_duplicate", "rejected_duplicate", "rejected"].includes(i.status) && i.dueDate && new Date(i.dueDate) < new Date()).length;
  const revisionNeeded = proposals.filter(p => p.status === "revision_requested").length;
  const { data: navNotifications = [] } = useQuery<ContractorNotification[]>({
    queryKey: ["/api/contractor-notifications"],
    select: (data: any) => snakeToCamel(data) as ContractorNotification[],
    refetchInterval: 30000,
  });
  const unreadMessages = navNotifications.filter((n: ContractorNotification) => !n.isRead).length;

  // Pending reminders for inline badges
  const { data: allPendingReminders = [] } = useQuery<ContractorReminder[]>({
    queryKey: ["/api/contractor-reminders", "pending"],
    queryFn: async () => {
      const r = await fetch("/api/contractor-reminders?status=pending", { credentials: "include" });
      return r.ok ? r.json() : [];
    },
    select: (data: any) => snakeToCamel(data) as ContractorReminder[],
    refetchInterval: 60000,
  });
  const reminderEntityIds = new Set(allPendingReminders.map(r => r.entityId).filter(Boolean));

  const [deepLinkContractId, setDeepLinkContractId] = useState<string | null>(null);
  const [deepLinkJobId, setDeepLinkJobId] = useState<string | null>(null);
  // A proposal created moments ago (job-board award) may not be in the loaded list yet;
  // remember it and open it once the proposals query refetches.
  const [pendingProposalId, setPendingProposalId] = useState<string | null>(null);
  useEffect(() => {
    if (!pendingProposalId) return;
    const found = proposals.find(p => p.id === pendingProposalId);
    if (found) { setSelectedProposal(found); setPendingProposalId(null); }
  }, [pendingProposalId, proposals]);
  const jobViews = jobBoardViewsFor(user);
  // Submitted job proposals wait for the same administrators: count them with the contract proposals.
  const proposalQueue = useProposalQueue(jobViews.canManage);
  const proposalsToReview = pendingProposals + awaitingReviewCount(proposalQueue.data);

  function handleSectionChange(s: HubSection, entityId?: string, statusFilterOverride?: string) {
    setSection(s);
    // Keep the URL in sync so deep-links and the browser back button reflect the current section.
    // Use replaceState (not pushState) to avoid polluting the history stack on every tab click.
    try {
      const _u = new URL(window.location.href);
      if (s === "dashboard") _u.searchParams.delete("section");
      else _u.searchParams.set("section", s);
      window.history.replaceState({}, "", _u.pathname + (_u.search || ""));
    } catch {}
    setSearch("");
    setStatusFilter(statusFilterOverride ?? "all");
    setCompanyFilter("all");
    setSortBy("date_desc");
    if (entityId) {
      if (s === "proposals") {
        const found = proposals.find(p => p.id === entityId);
        if (found) setSelectedProposal(found);
        else setPendingProposalId(entityId);
      }
      if (s === "invoices") {
        const found = invoices.find(i => i.id === entityId);
        if (found) setSelectedInvoice(found);
      }
      if (s === "contracts") {
        setDeepLinkContractId(entityId);
      }
      setDeepLinkJobId(s === "jobs" ? entityId : null);
    } else {
      setDeepLinkContractId(null);
      setDeepLinkJobId(null);
    }
  }

  function openBuilderForNew() {
    setEditingProposal(null);
    setNewProposal(true);
    setBuilderOpen(true);
  }

  function openBuilderForEdit(p: Proposal) {
    setEditingProposal(p);
    setNewProposal(false);
    setBuilderOpen(true);
    setSelectedProposal(null);
  }

  return (
    <div className="flex flex-col h-full bg-background overflow-hidden">
        {/* Content Header */}
        <div className="px-3 sm:px-6 py-3 sm:py-4 border-b shrink-0 flex items-center justify-between gap-2 sm:gap-4">
          <div className="min-w-0">
            <h1 className="text-base font-semibold truncate">
              {NAV_ITEMS.find(n => n.id === section)?.label}
            </h1>
            <p className="text-xs text-muted-foreground mt-0.5 hidden sm:block">
              {section === "dashboard" && (isAdmin ? "Review and manage all contractor activity" : "Your hub overview")}
              {section === "jobs" && (jobViews.canManage ? "Post contractor work and employee positions, then review proposals and applications" : "Browse opportunities, send proposals and apply for positions")}
              {section === "proposals" && (isAdmin ? `${proposals.length + (proposalQueue.data?.length ?? 0)} total · ${proposalsToReview} awaiting review` : `${proposals.length} total · ${revisionNeeded} need revision`)}
              {section === "contracts" && `${contracts.length} contract${contracts.length !== 1 ? "s" : ""}`}
              {section === "invoices" && `${invoices.length} invoice${invoices.length !== 1 ? "s" : ""} · ${overdueInvoices} overdue`}
              {section === "documents" && "Active working documents — drafts, pending review, and supporting files"}
              {section === "signatures" && "Legally trackable Documenso signing requests and completed PDFs"}
              {section === "onboarding" && (isAdmin ? "Manage contractor and employee onboarding packets" : "Your onboarding status and required steps")}
              {section === "payments" && "Payment history and remittance"}
              {section === "messages" && "Activity notifications and workflow events"}
              {section === "branding" && "Profile and proposal templates"}
              {section === "settings" && "Hub configuration"}
              {section === "trade" && "Non-cash and barter arrangements for compliance and 1099 reporting"}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <NotificationBell onNavigate={handleSectionChange} />
            {section === "proposals" && (
              <Button onClick={openBuilderForNew} data-testid="btn-new-proposal">
                <Plus className="h-4 w-4 sm:mr-1" />
                <span className="hidden sm:inline">New Proposal</span>
              </Button>
            )}
          </div>
        </div>

        {/* Section nav — horizontal scrollable top tabs */}
        <div className="border-b shrink-0 flex overflow-x-auto scrollbar-none bg-background">
          {NAV_ITEMS.map(item => {
            const badge =
              item.id === "proposals" ? (isAdmin ? proposalsToReview : revisionNeeded) :
              item.id === "invoices" ? overdueInvoices :
              item.id === "messages" ? unreadMessages : 0;
            return (
              <button
                key={item.id}
                onClick={() => handleSectionChange(item.id)}
                className={cn(
                  "flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium whitespace-nowrap border-b-2 transition-colors shrink-0",
                  section === item.id ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"
                )}
                data-testid={`tab-nav-${item.id}`}
              >
                <item.icon className="h-4 w-4" />
                <span>{item.label}</span>
                {badge > 0 && (
                  <span className="ml-0.5 inline-flex items-center justify-center h-4 min-w-4 rounded-full text-xs font-bold px-1 bg-primary text-primary-foreground">{badge}</span>
                )}
              </button>
            );
          })}
        </div>

        {/* Content Area */}
        <ScrollArea className="flex-1">
          <div className="p-3 sm:p-6">
            {/* Dashboard */}
            {section === "dashboard" && (
              <DashboardSection
                proposals={proposals} invoices={invoices} contracts={contracts}
                isAdmin={isAdmin} onNavigate={handleSectionChange}
                expiryWarningDays={hubExpiryWarningDays}
              />
            )}
            {section === "dashboard" && (jobViews.canManage || jobViews.canBrowse) && (
              <div className="mt-6">
                <JobBoardSummaryCard mode={jobViews.canManage ? "admin" : "worker"} onOpen={() => handleSectionChange("jobs")} />
              </div>
            )}

            {/* Jobs (job board) */}
            {section === "jobs" && !isAdmin && <div className="mb-4"><MyContractorRequirementsCard context="jobs" /></div>}
            {section === "jobs" && (
              <JobBoardSection user={user} initialJobId={deepLinkJobId} onNavigate={(s, id) => handleSectionChange(s, id)} />
            )}

            {/* Proposals */}
            {section === "proposals" && (
              <div className="space-y-4">
                {(jobViews.canManage || jobViews.canBrowse) && (
                  <div className="space-y-2" data-testid="proposals-job-board">
                    <h2 className="text-base font-semibold">{jobViews.canManage ? "Job Board proposals" : "Job proposals and applications"}</h2>
                    <p className="text-xs text-muted-foreground">{jobViews.canManage
                      ? "Every proposal contractors submitted for your jobs. Accepting one approves it and creates its contract."
                      : "Review job submissions here. Awarded job proposals become separate contract proposals below."}</p>
                    {jobViews.canManage
                      ? <ProposalReviewQueue onNavigate={(s, id) => handleSectionChange(s, id)} />
                      : <JobBoardSection user={user} initialWorkerTab="proposals" onNavigate={(s, id) => handleSectionChange(s, id)} />}
                    <h2 className="text-base font-semibold pt-3 border-t">Contract proposals</h2>
                  </div>
                )}

                {proposalsError && (
                  <div className="rounded-md border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive flex items-center gap-2" data-testid="proposals-error-banner">
                    <AlertCircle className="h-4 w-4 shrink-0" />
                    <span>{(proposalsError as Error).message || "Failed to load proposals. Check that the Contractor Hub feature is enabled for your account."}</span>
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search proposals..." className="h-8 max-w-xs flex-1 min-w-[160px]" data-testid="input-search-proposals" />
                  <Select value={statusFilter} onValueChange={setStatusFilter}>
                    <SelectTrigger className="h-8 w-36" data-testid="select-proposal-status-filter"><SelectValue placeholder="All Status" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All Status</SelectItem>
                      {Object.entries(PROPOSAL_STATUS_CONFIG).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  {isAdmin && allCompanies.length > 0 && (
                    <Select value={companyFilter} onValueChange={setCompanyFilter}>
                      <SelectTrigger className="h-8 w-40" data-testid="select-proposal-company-filter"><SelectValue placeholder="All Companies" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All Companies</SelectItem>
                        {allCompanies.map(c => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  )}
                  <Select value={sortBy} onValueChange={setSortBy}>
                    <SelectTrigger className="h-8 w-36" data-testid="select-proposal-sort">
                      <ArrowUpDown className="h-3.5 w-3.5 mr-1 text-muted-foreground" />
                      <SelectValue placeholder="Sort" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="date_desc">Newest First</SelectItem>
                      <SelectItem value="date_asc">Oldest First</SelectItem>
                      <SelectItem value="amount_desc">Amount: High → Low</SelectItem>
                      <SelectItem value="amount_asc">Amount: Low → High</SelectItem>
                    </SelectContent>
                  </Select>
                  <div className="flex items-center border rounded-md overflow-hidden shrink-0">
                    <Button variant={proposalLifecycleGroup === 'active' ? 'secondary' : 'ghost'} size="sm" className="h-8 px-3 text-xs rounded-none border-0" onClick={() => setProposalLifecycleGroup('active')} data-testid="btn-proposals-active">Active</Button>
                    <Button variant={proposalLifecycleGroup === 'archived' ? 'secondary' : 'ghost'} size="sm" className="h-8 px-3 text-xs rounded-none border-0 border-x" onClick={() => setProposalLifecycleGroup('archived')} data-testid="btn-proposals-archive"><Archive className="h-3 w-3 mr-1" />Archive</Button>
                    <Button variant={proposalLifecycleGroup === 'all' ? 'secondary' : 'ghost'} size="sm" className="h-8 px-3 text-xs rounded-none border-0" onClick={() => setProposalLifecycleGroup('all')} data-testid="btn-proposals-all">All</Button>
                  </div>
                </div>

                {proposalsLoading ? (
                  <div className="flex items-center justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
                ) : filteredProposals.length === 0 ? (
                  <div className="text-center py-12 text-muted-foreground border border-dashed rounded-lg">
                    <FileText className="h-10 w-10 mx-auto mb-3 opacity-30" />
                    <p className="font-medium">
                      {proposals.length === 0
                        ? proposalLifecycleGroup === 'archived' ? "No archived proposals"
                          : proposalLifecycleGroup === 'all' ? "No proposals yet"
                          : "No active proposals"
                        : "No proposals match your filter"}
                    </p>
                    <p className="text-xs mt-1">
                      {proposals.length === 0 && proposalLifecycleGroup === 'active'
                        ? isAdmin
                          ? "Active proposals (draft, submitted, under review) will appear here."
                          : "Create a proposal to get started — your drafts and submitted proposals appear here."
                        : proposals.length === 0 && proposalLifecycleGroup === 'archived'
                          ? "Approved, rejected, and converted proposals are stored here."
                          : null}
                    </p>
                    {!isAdmin && proposals.length === 0 && proposalLifecycleGroup !== 'archived' && (
                      <Button className="mt-3" onClick={openBuilderForNew} data-testid="btn-first-proposal">
                        <Plus className="h-4 w-4 mr-1" /> Create First Proposal
                      </Button>
                    )}
                    {isAdmin && proposals.length === 0 && proposalLifecycleGroup === 'active' && (
                      <div className="mt-3 flex flex-col items-center gap-2">
                        <p className="text-xs text-muted-foreground/70">Contractors submit proposals for review — or create one on their behalf.</p>
                        <Button variant="outline" size="sm" onClick={openBuilderForNew} data-testid="btn-admin-first-proposal">
                          <Plus className="h-4 w-4 mr-1" /> Create Proposal for Contractor
                        </Button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="space-y-4">
                    {/* Awaiting Review — pinned section for admins */}
                    {isAdmin && (() => {
                      const NEEDS_REVIEW_STATUSES = ["submitted", "sent", "viewed", "pending", "under_review", "negotiation"];
                      const awaitingInFilter = filteredProposals.filter(p => NEEDS_REVIEW_STATUSES.includes(p.status));
                      if (awaitingInFilter.length === 0) return null;
                      return (
                        <div className="space-y-2" data-testid="section-awaiting-review">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-400">Awaiting Review</span>
                            <span className="text-xs bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-400 px-1.5 py-0.5 rounded-full font-semibold">{awaitingInFilter.length}</span>
                          </div>
                          {awaitingInFilter.map(proposal => (
                            <div
                              key={proposal.id}
                              className="border-2 border-amber-300 dark:border-amber-700 rounded-lg p-4 bg-amber-50/50 dark:bg-amber-950/20 hover:bg-amber-50 dark:hover:bg-amber-950/30 transition-colors cursor-pointer group"
                              onClick={() => setSelectedProposal(proposal)}
                              data-testid={`row-awaiting-proposal-${proposal.id}`}
                            >
                              <div className="flex items-start justify-between gap-4">
                                <div className="flex-1 min-w-0">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <p className="font-medium text-sm truncate">{proposal.title || "Untitled Proposal"}</p>
                                    <ProposalBadge status={proposal.status} />
                                    {proposal.status === "sent" && <EmailStatusBadge notes={proposal.lastSentEventNotes} />}
                                    {proposal.isChangeOrder && <span className="text-xs bg-purple-100 text-purple-700 rounded px-1.5 py-0.5">Change Order</span>}
                                    {(proposal.version || 1) > 1 && <span className="text-xs text-muted-foreground">V{proposal.version}</span>}
                                  </div>
                                  <div className="flex items-center gap-3 mt-1 text-xs text-muted-foreground flex-wrap">
                                    <span>{proposal.proposalNumber}</span>
                                    <span>·</span>
                                    <span>Submitted {fmtDate(proposal.issueDate)}</span>
                                    <span>·</span>
                                    <span className="font-semibold text-foreground">{fmt(proposal.amount)}</span>
                                  </div>
                                  <WorkflowNote workflow={proposal.workflow} viewer="administrator" />
                                </div>
                                <div className="flex items-center gap-1 shrink-0" onClick={e => e.stopPropagation()}>
                                  <Button size="sm" variant="ghost" className="h-8 px-2 text-green-600 text-xs" onClick={() => proposalActionMutation.mutate({ id: proposal.id, action: "accept" })} disabled={proposalActionMutation.isPending} data-testid={`btn-accept-awaiting-${proposal.id}`}>
                                    <CheckCircle className="h-3.5 w-3.5 sm:mr-1" /><span className="hidden sm:inline">Approve</span>
                                  </Button>
                                  <Button size="sm" variant="ghost" className="h-8 px-2 text-orange-600 text-xs" onClick={() => proposalActionMutation.mutate({ id: proposal.id, action: "request-revision" })} disabled={proposalActionMutation.isPending} data-testid={`btn-revision-awaiting-${proposal.id}`}>
                                    <RotateCcw className="h-3.5 w-3.5 sm:mr-1" /><span className="hidden sm:inline">Revise</span>
                                  </Button>
                                  <Button size="sm" variant="ghost" className="h-8 px-2 text-red-500 text-xs" onClick={() => { if (confirm("Reject this proposal?")) proposalActionMutation.mutate({ id: proposal.id, action: "reject", body: { rejectionReason: "" } }); }} disabled={proposalActionMutation.isPending} data-testid={`btn-reject-awaiting-${proposal.id}`}>
                                    <XCircle className="h-3.5 w-3.5 sm:mr-1" /><span className="hidden sm:inline">Reject</span>
                                  </Button>
                                  <ChevronRight className="h-4 w-4 text-muted-foreground" />
                                </div>
                              </div>
                            </div>
                          ))}
                          {filteredProposals.filter(p => !NEEDS_REVIEW_STATUSES.includes(p.status)).length > 0 && (
                            <div className="border-t pt-2 mt-2">
                              <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">All Proposals</span>
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {/* Main proposals list — proposals needing review are shown above in Awaiting Review section */}
                    <div className="space-y-2">
                      {filteredProposals.filter(p => !(isAdmin && ["submitted", "sent", "viewed", "pending", "under_review", "negotiation"].includes(p.status))).map(proposal => (
                        <div
                          key={proposal.id}
                          className="border rounded-lg p-4 hover:bg-muted/30 transition-colors cursor-pointer group"
                          onClick={() => setSelectedProposal(proposal)}
                          data-testid={`row-proposal-${proposal.id}`}
                        >
                          <div className="flex items-start justify-between gap-4">
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <p className="font-medium text-sm truncate">{proposal.title || "Untitled Proposal"}</p>
                                <ProposalBadge status={proposal.status} />
                                {proposal.status === "sent" && <EmailStatusBadge notes={proposal.lastSentEventNotes} />}
                                {proposal.isChangeOrder && <span className="text-xs bg-purple-100 text-purple-700 rounded px-1.5 py-0.5">Change Order</span>}
                                {(proposal.version || 1) > 1 && <span className="text-xs text-muted-foreground">V{proposal.version}</span>}
                              </div>
                              <div className="flex items-center gap-3 mt-1 text-xs text-muted-foreground flex-wrap">
                                <span>{proposal.proposalNumber}</span>
                                <span>·</span>
                                <span>Issued {fmtDate(proposal.issueDate)}</span>
                                {proposal.expirationDate && <><span>·</span><span>Expires {fmtDate(proposal.expirationDate)}</span></>}
                                <span>·</span>
                                <span className="font-semibold text-foreground">{fmt(proposal.amount)}</span>
                              </div>
                              {proposal.description && <p className="text-xs text-muted-foreground mt-1 truncate">{proposal.description}</p>}
                              <WorkflowNote workflow={proposal.workflow} viewer={isAdmin ? "administrator" : "contractor"} />
                            </div>
                            <div className="flex items-center gap-1 shrink-0" onClick={e => e.stopPropagation()}>
                              {isAdmin && proposal.status === "approved" && proposalLifecycleGroup !== 'archived' && (
                                <Button size="sm" variant="ghost" className="h-8 px-2 text-primary text-xs" onClick={() => proposalActionMutation.mutate({ id: proposal.id, action: "convert-to-invoice" })} data-testid={`btn-convert-invoice-${proposal.id}`}>
                                  <FilePlus className="h-3.5 w-3.5 sm:mr-1" /><span className="hidden sm:inline">Invoice</span>
                                </Button>
                              )}
                              {/* Restore — directly restorable terminal statuses */}
                              {isAdmin && proposalLifecycleGroup === 'archived' && ['rejected', 'expired', 'cancelled', 'archived_to_documents'].includes(proposal.status) && (
                                <Button size="sm" variant="ghost" className="h-8 px-2 text-emerald-600 text-xs opacity-0 group-hover:opacity-100" onClick={() => { setRestoreDialogProposal(proposal); setRestoreReason(""); setRestoreTargetStatus("revision_requested"); }} data-testid={`btn-restore-proposal-${proposal.id}`}>
                                  <RotateCcw className="h-3.5 w-3.5 sm:mr-1" /><span className="hidden sm:inline">Restore</span>
                                </Button>
                              )}
                              {/* Restore — manually archived proposals (is_archived flag, non-finalized status) */}
                              {isAdmin && proposalLifecycleGroup === 'archived' && !!(proposal as any).isArchived && !['rejected', 'expired', 'cancelled', 'approved', 'superseded', 'voided', 'converted_to_contract', 'archived_to_documents'].includes(proposal.status) && (
                                <Button size="sm" variant="ghost" className="h-8 px-2 text-emerald-600 text-xs opacity-0 group-hover:opacity-100" onClick={() => { setRestoreDialogProposal(proposal); setRestoreReason(""); setRestoreTargetStatus("draft"); }} data-testid={`btn-restore-flag-proposal-${proposal.id}`}>
                                  <RotateCcw className="h-3.5 w-3.5 sm:mr-1" /><span className="hidden sm:inline">Restore</span>
                                </Button>
                              )}
                              {/* Archive — on active-tab proposals (non-finalized) */}
                              {isAdmin && proposalLifecycleGroup === 'active' && !['approved', 'converted_to_contract', 'signed', 'fully_signed'].includes(proposal.status) && (
                                <Button size="sm" variant="ghost" className="h-8 w-8 p-0 text-muted-foreground opacity-0 group-hover:opacity-100" onClick={() => { if (confirm("Archive this proposal? It will move to the Archive tab.")) proposalActionMutation.mutate({ id: proposal.id, action: "archive" }); }} data-testid={`btn-archive-proposal-${proposal.id}`}>
                                  <Archive className="h-3.5 w-3.5" />
                                </Button>
                              )}
                              {["draft", "revision_requested"].includes(proposal.status) && proposalLifecycleGroup !== 'archived' && (
                                <Button size="sm" variant="ghost" className="h-8 w-8 p-0 opacity-100 sm:opacity-0 sm:group-hover:opacity-100" onClick={() => openBuilderForEdit(proposal)} data-testid={`btn-edit-proposal-${proposal.id}`}>
                                  <Edit className="h-4 w-4" />
                                </Button>
                              )}
                              {["draft", "rejected"].includes(proposal.status) && proposalLifecycleGroup !== 'archived' && (
                                <Button size="sm" variant="ghost" className="h-8 w-8 p-0 text-red-500 opacity-100 sm:opacity-0 sm:group-hover:opacity-100" onClick={() => { if (confirm("Delete this proposal?")) deleteMutation.mutate(proposal.id); }} data-testid={`btn-delete-proposal-${proposal.id}`}>
                                  <Trash2 className="h-4 w-4" />
                                </Button>
                              )}
                              <ChevronRight className="h-4 w-4 text-muted-foreground" />
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Restore Proposal Dialog */}
            <Dialog open={!!restoreDialogProposal} onOpenChange={open => { if (!open) setRestoreDialogProposal(null); }}>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Restore Proposal</DialogTitle>
                  <p className="text-sm text-muted-foreground mt-1">Restore <span className="font-medium">"{restoreDialogProposal?.title || 'Untitled Proposal'}"</span> from the archive back to an active state.</p>
                </DialogHeader>
                <div className="space-y-4 py-2">
                  <div>
                    <p className="text-sm font-medium mb-1.5">Reason for restoring <span className="text-destructive">*</span></p>
                    <Textarea value={restoreReason} onChange={e => setRestoreReason(e.target.value)} placeholder="Why is this proposal being restored?" className="min-h-[80px]" data-testid="textarea-restore-reason" />
                  </div>
                  <div>
                    <p className="text-sm font-medium mb-1.5">Restore to status</p>
                    <Select value={restoreTargetStatus} onValueChange={setRestoreTargetStatus}>
                      <SelectTrigger data-testid="select-restore-target-status"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="revision_requested">Revision Requested</SelectItem>
                        <SelectItem value="negotiation">In Negotiation</SelectItem>
                        <SelectItem value="draft">Draft</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setRestoreDialogProposal(null)}>Cancel</Button>
                  <Button disabled={!restoreReason.trim() || restoreMutation.isPending} onClick={() => restoreDialogProposal && restoreMutation.mutate({ id: restoreDialogProposal.id, reason: restoreReason, targetStatus: restoreTargetStatus })} data-testid="btn-confirm-restore-proposal">
                    {restoreMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                    Restore Proposal
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            {/* Contracts */}
            {section === "contracts" && <ContractsSection isAdmin={isAdmin} currentUserRole={user?.role} reminderEntityIds={reminderEntityIds} initialSelectedId={deepLinkContractId} initialStatusFilter={statusFilter !== "all" ? statusFilter : null} expiryWarningDays={hubExpiryWarningDays} onCreateProposal={openBuilderForNew} />}

            {/* Invoices */}
            {section === "invoices" && (
              <div className="space-y-4">
                {!isAdmin && <MyContractorRequirementsCard context="invoices" />}
                <div className="flex items-center gap-2 flex-wrap">
                  <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search invoices..." className="h-8 max-w-xs" data-testid="input-search-invoices" />
                  <Select value={statusFilter} onValueChange={setStatusFilter}>
                    <SelectTrigger className="h-8 w-40" data-testid="select-invoice-status-filter"><SelectValue placeholder="All Status" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All Status</SelectItem>
                      {Object.entries(INVOICE_STATUS_CONFIG).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Button variant={showInvoiceCompleted ? "secondary" : "ghost"} size="sm" className="h-8 gap-1.5 text-xs shrink-0"
                    onClick={() => setShowInvoiceCompleted(v => !v)} data-testid="btn-toggle-invoice-completed">
                    <CheckSquare className="h-3.5 w-3.5" />
                    {showInvoiceCompleted ? "Hide Paid" : "Show Paid"}
                  </Button>
                  {!isAdmin && invoices.some(i => i.status === "draft") && (
                    <p className="text-xs text-muted-foreground ml-auto">
                      Draft invoices can be submitted for approval using the Submit button on each row.
                    </p>
                  )}
                </div>

                {invoicesLoading ? (
                  <div className="flex items-center justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
                ) : filteredInvoices.length === 0 ? (
                  <div className="text-center py-12 text-muted-foreground border border-dashed rounded-lg">
                    <Receipt className="h-10 w-10 mx-auto mb-3 opacity-30" />
                    <p className="font-medium">{invoices.length === 0 ? "No invoices yet" : "No invoices match your filter"}</p>
                    <p className="text-xs mt-1">{invoices.length === 0 ? "Invoices are created from approved proposals or added manually." : "Try adjusting your search or filter."}</p>
                    {isAdmin && invoices.length === 0 && (
                      <Button variant="outline" size="sm" className="mt-3" onClick={openBuilderForNew} data-testid="btn-admin-first-invoice">
                        <Plus className="h-4 w-4 mr-1" /> Create Proposal (generates invoice)
                      </Button>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {filteredInvoices.map(invoice => {
                      const proposalStatus = getProposalStatus(invoice.proposalId);
                      const isBlocked = !!invoice.proposalId && !!proposalStatus && proposalStatus !== "approved";
                      const balance = parseFloat(invoice.balanceDue ?? invoice.amount ?? "0");
                      const isOverdue = !["paid", "voided", "voided_duplicate", "rejected_duplicate", "rejected"].includes(invoice.status) && invoice.dueDate && new Date(invoice.dueDate) < new Date();
                      return (
                        <div key={invoice.id} className="border rounded-lg p-4 hover:bg-muted/30 transition-colors"
                          data-testid={`row-invoice-${invoice.id}`}>
                          <div className="flex items-start justify-between gap-4">
                            <div className="flex-1 min-w-0 cursor-pointer" onClick={() => setSelectedInvoice(invoice)}>
                              <div className="flex items-center gap-2 flex-wrap">
                                <p className="font-medium text-sm">Invoice #{invoice.invoiceNumber || invoice.id.slice(0, 8)}</p>
                                {invoice.title && <p className="text-sm text-muted-foreground truncate">{invoice.title}</p>}
                                <InvoiceBadge status={isOverdue ? "overdue" : invoice.status} />
                                {isBlocked && (
                                  <span className="inline-flex items-center gap-1 text-xs text-orange-600 bg-orange-50 dark:bg-orange-950/20 rounded px-1.5 py-0.5">
                                    <Lock className="h-3 w-3" /> Proposal not approved
                                  </span>
                                )}
                                {reminderEntityIds.has(invoice.id) && (
                                  <span className="inline-flex items-center gap-1 text-xs bg-amber-100 text-amber-700 dark:bg-amber-950/30 dark:text-amber-400 rounded px-1.5 py-0.5" data-testid={`badge-reminder-invoice-${invoice.id}`}>
                                    <Clock className="h-3 w-3" /> Reminder
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-3 mt-1 text-xs text-muted-foreground flex-wrap">
                                <span>Due {fmtDate(invoice.dueDate)}</span>
                                <span>·</span>
                                <span className="font-semibold text-foreground">{fmt(invoice.amount)}</span>
                                {balance > 0 && balance < parseFloat(invoice.amount || "0") && (
                                  <><span>·</span><span className="text-orange-600">Balance: {fmt(balance)}</span></>
                                )}
                                {balance <= 0 && <><span>·</span><span className="text-green-600">Paid in full</span></>}
                              </div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              {!isAdmin && invoice.status === "draft" && !isBlocked && (
                                <Button size="sm" variant="outline" className="h-7 text-xs border-primary text-primary hover:bg-primary/10"
                                  onClick={async (e) => {
                                    e.stopPropagation();
                                    try {
                                      await apiRequest("POST", `/api/contractor-invoices/${invoice.id}/submit`, {});
                                      queryClient.invalidateQueries({ queryKey: ["/api/contractor-invoices"] });
                                      toast({ title: "Invoice submitted for approval" });
                                    } catch {
                                      toast({ title: "Failed to submit invoice", variant: "destructive" });
                                    }
                                  }}
                                  data-testid={`btn-submit-invoice-${invoice.id}`}>
                                  <Send className="h-3 w-3 mr-1" /> Submit
                                </Button>
                              )}
                              {!isAdmin && invoice.status === "draft" && isBlocked && (
                                <span className="text-xs text-muted-foreground italic">Awaiting proposal approval</span>
                              )}
                              {isAdmin && <InvoiceAdminActions invoice={invoice} compact />}
                              <a href={`/api/contractor-invoices/${invoice.id}/download`} target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()} data-testid={`btn-download-invoice-${invoice.id}`}>
                                <Button size="sm" variant="ghost" className="h-7 w-7 p-0" title="Download invoice">
                                  <Download className="h-3.5 w-3.5 text-muted-foreground" />
                                </Button>
                              </a>
                              {isAdmin && !["paid", "voided", "voided_duplicate", "rejected_duplicate", "rejected"].includes(invoice.status) && (
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild onClick={e => e.stopPropagation()}>
                                    <Button size="sm" variant="ghost" className="h-7 w-7 p-0" title="Admin actions" data-testid={`btn-invoice-admin-actions-${invoice.id}`}>
                                      <MoreHorizontal className="h-3.5 w-3.5" />
                                    </Button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent align="end">
                                    <DropdownMenuItem onSelect={() => { setVoidInvoiceTarget(invoice); setVoidInvoiceReason(""); }} data-testid={`menu-void-invoice-${invoice.id}`}>
                                      <Ban className="h-3.5 w-3.5 mr-2 text-red-500" /> Void Invoice
                                    </DropdownMenuItem>
                                    <DropdownMenuItem onSelect={() => { setDupInvoiceTarget(invoice); setDupOriginalId(""); setDupReason(""); setDupConfirmed(false); }} data-testid={`menu-mark-dup-invoice-${invoice.id}`}>
                                      <Copy className="h-3.5 w-3.5 mr-2 text-orange-500" /> Mark as Duplicate
                                    </DropdownMenuItem>
                                    <DropdownMenuItem onSelect={async () => { if (confirm("Archive this invoice? It will be hidden from the active list but can be restored.")) { try { await apiRequest("POST", `/api/contractor-invoices/${invoice.id}/archive`, {}); queryClient.invalidateQueries({ queryKey: ["/api/contractor-invoices"] }); toast({ title: "Invoice archived" }); } catch { toast({ title: "Failed to archive", variant: "destructive" }); } } }} data-testid={`menu-archive-invoice-${invoice.id}`}>
                                      <Archive className="h-3.5 w-3.5 mr-2 text-gray-500" /> Archive Invoice
                                    </DropdownMenuItem>
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              )}
                              {isAdmin && ["voided", "voided_duplicate", "rejected_duplicate", "rejected"].includes(invoice.status) && (
                                <Button size="sm" variant="ghost" className="h-7 px-2 text-xs text-muted-foreground" onClick={e => { e.stopPropagation(); setRestoreInvoiceTarget(invoice); setRestoreInvoiceReason(""); }} data-testid={`btn-restore-invoice-${invoice.id}`} title="Restore to draft">
                                  <RotateCcw className="h-3.5 w-3.5 mr-1" /> Restore
                                </Button>
                              )}
                              <ChevronRight className="h-4 w-4 text-muted-foreground mt-0.5 cursor-pointer" onClick={() => setSelectedInvoice(invoice)} />
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Invoice Admin Dialogs — portals, render regardless of section */}
            {/* Void Invoice Dialog */}
            <Dialog open={!!voidInvoiceTarget} onOpenChange={open => { if (!open) setVoidInvoiceTarget(null); }}>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Void Invoice #{voidInvoiceTarget?.invoiceNumber || voidInvoiceTarget?.id?.slice(0, 8)}</DialogTitle>
                </DialogHeader>
                <div className="space-y-4 py-2">
                  <p className="text-sm text-muted-foreground">
                    Voiding an invoice locks it and removes it from payable totals. This action is logged in the audit trail and cannot be undone without support.
                  </p>
                  <div>
                    <Label className="text-xs">Reason <span className="text-red-500">*</span></Label>
                    <Textarea
                      value={voidInvoiceReason}
                      onChange={e => setVoidInvoiceReason(e.target.value)}
                      placeholder="Explain why this invoice is being voided..."
                      rows={3}
                      data-testid="textarea-void-invoice-reason"
                    />
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setVoidInvoiceTarget(null)} disabled={voidInvoicePending}>Cancel</Button>
                  <Button
                    variant="destructive"
                    disabled={!voidInvoiceReason.trim() || voidInvoicePending}
                    data-testid="btn-confirm-void-invoice"
                    onClick={async () => {
                      if (!voidInvoiceTarget) return;
                      setVoidInvoicePending(true);
                      try {
                        await apiRequest("POST", `/api/contractor-invoices/${voidInvoiceTarget.id}/void`, { reason: voidInvoiceReason });
                        queryClient.invalidateQueries({ queryKey: ["/api/contractor-invoices"] });
                        toast({ title: "Invoice voided", description: `Invoice #${voidInvoiceTarget.invoiceNumber || voidInvoiceTarget.id.slice(0, 8)} has been voided.` });
                        setVoidInvoiceTarget(null);
                      } catch (e: any) {
                        toast({ title: "Failed to void invoice", description: e?.message, variant: "destructive" });
                      } finally { setVoidInvoicePending(false); }
                    }}
                  >
                    {voidInvoicePending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Ban className="h-4 w-4 mr-2" />}
                    Void Invoice
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            {/* Mark as Duplicate Dialog */}
            <Dialog open={!!dupInvoiceTarget} onOpenChange={open => { if (!open) setDupInvoiceTarget(null); }}>
              <DialogContent className="max-w-lg">
                <DialogHeader>
                  <DialogTitle>Mark Invoice as Duplicate</DialogTitle>
                </DialogHeader>
                <div className="space-y-4 py-2">
                  <p className="text-sm text-muted-foreground">
                    Mark <strong>Invoice #{dupInvoiceTarget?.invoiceNumber || dupInvoiceTarget?.id?.slice(0, 8)}</strong> as a duplicate.
                    It will be locked and excluded from payable totals. The original invoice remains active.
                  </p>
                  <div>
                    <Label className="text-xs">Original Invoice <span className="text-red-500">*</span></Label>
                    <Select value={dupOriginalId} onValueChange={setDupOriginalId}>
                      <SelectTrigger data-testid="select-dup-original-invoice"><SelectValue placeholder="Select the original invoice..." /></SelectTrigger>
                      <SelectContent>
                        {invoices
                          .filter(i => i.id !== dupInvoiceTarget?.id && !["voided", "voided_duplicate", "rejected_duplicate"].includes(i.status))
                          .map(i => (
                            <SelectItem key={i.id} value={i.id}>
                              #{i.invoiceNumber || i.id.slice(0, 8)} — {fmt(i.amount)} ({i.status})
                            </SelectItem>
                          ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-xs">Reason <span className="text-red-500">*</span></Label>
                    <Textarea
                      value={dupReason}
                      onChange={e => setDupReason(e.target.value)}
                      placeholder="e.g. Duplicate invoice created accidentally. Original is INV-XXXX."
                      rows={3}
                      data-testid="textarea-dup-reason"
                    />
                  </div>
                  <div className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      id="dup-confirm-cb"
                      checked={dupConfirmed}
                      onChange={e => setDupConfirmed(e.target.checked)}
                      className="mt-0.5"
                      data-testid="checkbox-dup-confirm"
                    />
                    <label htmlFor="dup-confirm-cb" className="text-xs text-muted-foreground cursor-pointer">
                      I confirm this invoice is a duplicate. It will be locked and removed from payable totals.
                    </label>
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setDupInvoiceTarget(null)} disabled={dupPending}>Cancel</Button>
                  <Button
                    variant="destructive"
                    disabled={!dupOriginalId || !dupReason.trim() || !dupConfirmed || dupPending}
                    data-testid="btn-confirm-mark-duplicate"
                    onClick={async () => {
                      if (!dupInvoiceTarget) return;
                      setDupPending(true);
                      try {
                        await apiRequest("POST", `/api/contractor-invoices/${dupInvoiceTarget.id}/mark-duplicate`, {
                          duplicateOfInvoiceId: dupOriginalId,
                          reason: dupReason,
                        });
                        queryClient.invalidateQueries({ queryKey: ["/api/contractor-invoices"] });
                        toast({ title: "Marked as duplicate", description: `Invoice #${dupInvoiceTarget.invoiceNumber || dupInvoiceTarget.id.slice(0, 8)} has been locked as a duplicate.` });
                        setDupInvoiceTarget(null);
                      } catch (e: any) {
                        toast({ title: "Failed to mark duplicate", description: e?.message, variant: "destructive" });
                      } finally { setDupPending(false); }
                    }}
                  >
                    {dupPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Copy className="h-4 w-4 mr-2" />}
                    Mark as Duplicate
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            {/* Restore Invoice Dialog */}
            <Dialog open={!!restoreInvoiceTarget} onOpenChange={open => { if (!open) setRestoreInvoiceTarget(null); }}>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Restore Invoice #{restoreInvoiceTarget?.invoiceNumber || restoreInvoiceTarget?.id?.slice(0, 8)}</DialogTitle>
                </DialogHeader>
                <div className="space-y-4 py-2">
                  <p className="text-sm text-muted-foreground">
                    Restoring will move this invoice back to <strong>Draft</strong> status, clear all void/rejection metadata, and log the action in the audit trail.
                  </p>
                  <div>
                    <Label className="text-xs">Reason <span className="text-red-500">*</span></Label>
                    <Textarea
                      value={restoreInvoiceReason}
                      onChange={e => setRestoreInvoiceReason(e.target.value)}
                      placeholder="Explain why this invoice is being restored to draft..."
                      rows={3}
                      data-testid="textarea-restore-invoice-reason"
                    />
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setRestoreInvoiceTarget(null)} disabled={restoreInvoicePending}>Cancel</Button>
                  <Button
                    disabled={!restoreInvoiceReason.trim() || restoreInvoicePending}
                    data-testid="btn-confirm-restore-invoice"
                    onClick={async () => {
                      if (!restoreInvoiceTarget) return;
                      setRestoreInvoicePending(true);
                      try {
                        await apiRequest("POST", `/api/contractor-invoices/${restoreInvoiceTarget.id}/restore`, { reason: restoreInvoiceReason });
                        queryClient.invalidateQueries({ queryKey: ["/api/contractor-invoices"] });
                        toast({ title: "Invoice restored", description: `Invoice #${restoreInvoiceTarget.invoiceNumber || restoreInvoiceTarget.id.slice(0, 8)} has been restored to draft.` });
                        setRestoreInvoiceTarget(null);
                      } catch (e: any) {
                        toast({ title: "Failed to restore invoice", description: e?.message, variant: "destructive" });
                      } finally { setRestoreInvoicePending(false); }
                    }}
                  >
                    {restoreInvoicePending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <RotateCcw className="h-4 w-4 mr-2" />}
                    Restore to Draft
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            {/* Working Documents */}
            {section === "documents" && <DocumentsSection />}

            {/* Documents & Signatures */}
            {section === "signatures" && <SignaturesSection />}

            {/* Onboarding */}
            {section === "onboarding" && <OnboardingSection isAdmin={isAdmin} />}

            {/* Payments */}
            {section === "payments" && <PaymentsSection invoices={invoices} />}

            {/* Messages */}
            {section === "messages" && <MessagesSection onNavigate={handleSectionChange} />}

            {/* Branding */}
            {section === "branding" && <BrandingSection />}

            {/* Settings */}
            {section === "settings" && <SettingsSection />}

            {/* Trade Compensation */}
            {section === "trade" && <TradeSection />}
          </div>
        </ScrollArea>

      {/* Proposal Detail Panel */}
      {selectedProposal && (
        <ProposalDetailPanel
          proposal={selectedProposal}
          onClose={() => setSelectedProposal(null)}
          isAdmin={isAdmin}
          onEdit={() => openBuilderForEdit(selectedProposal)}
          onRefresh={() => queryClient.invalidateQueries({ queryKey: ["/api/contractor-proposals"] })}
        />
      )}

      {/* Proposal Builder Sheet */}
      {builderOpen && (
        <ProposalBuilder
          // Force a fresh mount (fresh internal form state) whenever we switch
          // which proposal is open, including edit -> new-proposal without an
          // intervening close. Without this, a stale contractorId/companyId
          // from whatever was previously open in this same dialog instance
          // could silently carry over into a new proposal.
          key={newProposal ? "new" : editingProposal?.id ?? "new"}
          open={builderOpen}
          onClose={() => { setBuilderOpen(false); setEditingProposal(null); setNewProposal(false); }}
          proposal={newProposal ? null : editingProposal}
          isAdmin={isAdmin}
        />
      )}

      {/* Invoice Detail Panel */}
      {selectedInvoice && (
        <InvoiceDetailPanel
          invoice={selectedInvoice}
          onClose={() => setSelectedInvoice(null)}
          isAdmin={isAdmin}
          proposalStatus={getProposalStatus(selectedInvoice.proposalId)}
        />
      )}
    </div>
  );
}
