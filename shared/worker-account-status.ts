/**
 * Login/access status of one employee, shared by the API and the Employee pages.
 *
 * "unavailable" is client-only: the status request itself failed (or returned
 * nothing for this employee). It must never be shown as "Not provisioned".
 */
export type WorkerAccountStatus =
  | "not_provisioned"
  | "invitation_pending"
  | "invitation_expired"
  | "active"
  | "suspended"
  | "configuration_error";

export interface WorkerAccountSummary {
  status: WorkerAccountStatus;
  username: string | null;
  inviteId: string | null;
  inviteEmail: string | null;
  inviteExpiresAt: string | null;
  /** Plain-language reason, set only for configuration_error. */
  issue: string | null;
}

export type DisplayedAccountStatus = WorkerAccountStatus | "loading" | "unavailable";

export const ACCOUNT_STATUS_META: Record<DisplayedAccountStatus, { label: string; variant: "default" | "secondary" | "outline" | "destructive" }> = {
  not_provisioned: { label: "Not provisioned", variant: "outline" },
  invitation_pending: { label: "Invitation pending", variant: "secondary" },
  invitation_expired: { label: "Invitation expired", variant: "destructive" },
  active: { label: "Active", variant: "default" },
  suspended: { label: "Suspended", variant: "destructive" },
  configuration_error: { label: "Configuration error", variant: "destructive" },
  loading: { label: "Loading…", variant: "outline" },
  unavailable: { label: "Status unavailable", variant: "outline" },
};

/** What to show for one employee, given the state of the status request. */
export function displayedAccountStatus(
  query: { isLoading: boolean; isError: boolean; data?: Record<string, { status?: string }> | null },
  workerId: string,
): DisplayedAccountStatus {
  if (query.isLoading) return "loading";
  if (query.isError || !query.data || typeof query.data !== "object") return "unavailable";
  const status = query.data[workerId]?.status;
  return status && status in ACCOUNT_STATUS_META ? (status as DisplayedAccountStatus) : "unavailable";
}

/** An invitation may be (re)sent only when the employee has no login at all. */
export const canSendInvite = (s: DisplayedAccountStatus) =>
  s === "not_provisioned" || s === "invitation_pending" || s === "invitation_expired";

export interface WorkerAccountFacts {
  workerCompanyId: string;
  /** Non-platform logins linked to the employee. */
  logins: { companyId: string | null; isActive: boolean }[];
  linkNeedsReview: boolean;
  pendingInviteExpiresAt: Date | null;
  hasPendingInvite: boolean;
}

export function deriveWorkerAccountStatus(f: WorkerAccountFacts, now: Date = new Date()): { status: WorkerAccountStatus; issue: string | null } {
  if (f.logins.some((l) => l.companyId !== f.workerCompanyId)) {
    return { status: "configuration_error", issue: "The linked login belongs to a different company." };
  }
  const active = f.logins.filter((l) => l.isActive).length;
  if (active > 1) return { status: "configuration_error", issue: `${active} active logins are linked to this employee.` };
  if (active === 1) return { status: "active", issue: null };
  if (f.logins.length) return { status: "suspended", issue: null };
  if (f.linkNeedsReview) return { status: "configuration_error", issue: "The account link needs review: that login is already linked to another employee." };
  if (f.hasPendingInvite) {
    const expired = !!f.pendingInviteExpiresAt && f.pendingInviteExpiresAt.getTime() <= now.getTime();
    return { status: expired ? "invitation_expired" : "invitation_pending", issue: null };
  }
  return { status: "not_provisioned", issue: null };
}
