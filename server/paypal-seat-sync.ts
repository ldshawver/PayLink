/**
 * Keeps each PayPal subscription's quantity in step with the company's active
 * employee count. One quantity unit is $1 of the monthly bill
 * ($29 base + $4 per active employee, see paypal-pricing.ts).
 *
 * PayPal may ask the subscriber to approve a revision (for example when the
 * monthly amount goes up). When it does, the approval link is kept on the
 * company so a tenant admin can approve it from the Billing page, and the
 * quantity on file is only changed once PayPal reports the new quantity.
 *
 * No money moves here: PayPal bills on its own schedule. Sandbox unless
 * PAYPAL_ENV=live. The scheduled job is off unless PAYPAL_SEAT_SYNC_ENABLED=true.
 *
 * Needs migration 0052, which the app never applies itself: the migration
 * workflow applies it after a verified backup. Until 0052 is recorded in the
 * ledger, everything here is a no-op (see paypalSeatSyncReady).
 */
import { sql } from "drizzle-orm";
import { db } from "./db";
import { paypalRequest, type PaypalDeps } from "./paypal-client";
import { paypalQuantity } from "./paypal-pricing";

let readyCache = false;
let notReadyLogged = false;
/**
 * True once migration 0052 is applied and recorded. Only a positive answer is
 * cached, so the feature turns on without a restart after the workflow runs.
 */
export async function paypalSeatSyncReady(): Promise<boolean> {
  if (readyCache) return true;
  try {
    const r = await db.execute(sql`
      SELECT (to_regclass('paylink_migrations.applied') IS NOT NULL
              AND EXISTS (SELECT 1 FROM information_schema.columns
                          WHERE table_schema = 'public' AND table_name = 'companies'
                            AND column_name = 'paypal_revision_approve_url')
              AND EXISTS (SELECT 1 FROM paylink_migrations.applied WHERE version = '0052')) AS ok
    `);
    readyCache = !!(r.rows[0] as { ok?: boolean } | undefined)?.ok;
  } catch {
    readyCache = false;
  }
  return readyCache;
}

/**
 * The revision waiting on the subscriber's approval, for the Billing page.
 * Both null before migration 0052 or when nothing is waiting.
 */
export async function readPaypalRevision(companyId: string): Promise<{ pendingQuantity: number | null; revisionApproveUrl: string | null }> {
  const none = { pendingQuantity: null, revisionApproveUrl: null };
  if (!(await paypalSeatSyncReady())) return none;
  const r = await db.execute(sql`
    SELECT paypal_pending_quantity, paypal_revision_approve_url FROM companies WHERE id = ${companyId}
  `);
  const row = r.rows[0] as { paypal_pending_quantity?: number | null; paypal_revision_approve_url?: string | null } | undefined;
  if (!row) return none;
  return {
    pendingQuantity: row.paypal_pending_quantity ?? null,
    revisionApproveUrl: isPaypalHostedUrl(row.paypal_revision_approve_url) ? row.paypal_revision_approve_url! : null,
  };
}

/** Statuses in which PayPal is actively billing the company. */
export const SEAT_SYNC_STATUSES = ["active_paid", "past_due", "grace_period"] as const;

export interface SeatSyncInput {
  subscriptionId: string | null | undefined;
  subscriptionStatus: string | null | undefined;
  currentQuantity: number | null | undefined;
  pendingQuantity: number | null | undefined;
  activeEmployees: number;
}

export type SeatSyncPlan =
  | { action: "none"; reason: "no_subscription" | "not_billing" | "in_sync" | "awaiting_approval"; desiredQuantity: number }
  | { action: "revise"; desiredQuantity: number };

/** Pure decision: should this company's PayPal quantity be revised? */
export function planSeatRevision(input: SeatSyncInput): SeatSyncPlan {
  const desiredQuantity = Number(paypalQuantity(input.activeEmployees));
  if (!input.subscriptionId) return { action: "none", reason: "no_subscription", desiredQuantity };
  const status = (input.subscriptionStatus || "").trim().toLowerCase();
  if (!(SEAT_SYNC_STATUSES as readonly string[]).includes(status)) {
    return { action: "none", reason: "not_billing", desiredQuantity };
  }
  if (Number(input.currentQuantity) === desiredQuantity) return { action: "none", reason: "in_sync", desiredQuantity };
  if (input.pendingQuantity != null && Number(input.pendingQuantity) === desiredQuantity) {
    return { action: "none", reason: "awaiting_approval", desiredQuantity };
  }
  return { action: "revise", desiredQuantity };
}

interface ReviseResponse { plan_overridden?: boolean; links?: Array<{ rel?: string; href?: string }> }

/**
 * Asks PayPal to change the subscription quantity. Returns the subscriber
 * approval link when PayPal requires one, otherwise null (applied directly).
 */
export async function revisePaypalQuantity(
  subscriptionId: string,
  quantity: number,
  deps: PaypalDeps = {},
): Promise<{ approveUrl: string | null }> {
  const response = await paypalRequest<ReviseResponse>(
    `/v1/billing/subscriptions/${encodeURIComponent(subscriptionId)}/revise`,
    { method: "POST", body: { quantity: String(quantity) } },
    deps,
  );
  const approve = (response.links || []).find((link) => link.rel === "approve");
  if (!approve) return { approveUrl: null };
  if (!isPaypalHostedUrl(approve.href)) throw new Error("PayPal returned an approval link outside paypal.com");
  return { approveUrl: approve.href! };
}

/** Only PayPal's own https hosts are kept as approval links. */
export function isPaypalHostedUrl(href: string | null | undefined): boolean {
  if (!href) return false;
  try {
    const url = new URL(href);
    if (url.protocol !== "https:") return false;
    const host = url.hostname.toLowerCase();
    return host === "paypal.com" || host.endsWith(".paypal.com");
  } catch {
    return false;
  }
}

export interface SeatSyncResult {
  companyId: string;
  outcome: "skipped" | "revised" | "approval_required" | "failed";
  reason?: string;
  desiredQuantity: number;
}

export async function syncPaypalSeatsForCompany(companyId: string, deps: PaypalDeps = {}): Promise<SeatSyncResult> {
  const companyRes = await db.execute(sql`
    SELECT subscription_status, paypal_subscription_id, paypal_quantity, paypal_pending_quantity
    FROM companies WHERE id = ${companyId}
  `);
  const company = companyRes.rows[0] as {
    subscription_status?: string; paypal_subscription_id?: string | null;
    paypal_quantity?: number | null; paypal_pending_quantity?: number | null;
  } | undefined;
  const countRes = await db.execute(sql`
    SELECT COUNT(*)::int AS count FROM workers WHERE company_id = ${companyId} AND status = 'active'
  `);
  const activeEmployees = Number((countRes.rows[0] as { count?: number } | undefined)?.count ?? 0);
  const plan = planSeatRevision({
    subscriptionId: company?.paypal_subscription_id,
    subscriptionStatus: company?.subscription_status,
    currentQuantity: company?.paypal_quantity,
    pendingQuantity: company?.paypal_pending_quantity,
    activeEmployees,
  });
  if (plan.action === "none") {
    return { companyId, outcome: "skipped", reason: plan.reason, desiredQuantity: plan.desiredQuantity };
  }
  try {
    const { approveUrl } = await revisePaypalQuantity(company!.paypal_subscription_id!, plan.desiredQuantity, deps);
    if (approveUrl) {
      await db.execute(sql`
        UPDATE companies
        SET paypal_pending_quantity = ${plan.desiredQuantity},
            paypal_revision_approve_url = ${approveUrl},
            paypal_seat_synced_at = NOW()
        WHERE id = ${companyId}
      `);
      return { companyId, outcome: "approval_required", desiredQuantity: plan.desiredQuantity };
    }
    await db.execute(sql`
      UPDATE companies
      SET paypal_quantity = ${plan.desiredQuantity},
          paypal_pending_quantity = NULL,
          paypal_revision_approve_url = NULL,
          paypal_seat_synced_at = NOW()
      WHERE id = ${companyId}
    `);
    return { companyId, outcome: "revised", desiredQuantity: plan.desiredQuantity };
  } catch (e) {
    const reason = e instanceof Error ? e.message : "revise failed";
    return { companyId, outcome: "failed", reason, desiredQuantity: plan.desiredQuantity };
  }
}

/** Sweep every company with a live PayPal subscription. Safe to run repeatedly. */
export async function runPaypalSeatSync(deps: PaypalDeps = {}): Promise<Record<SeatSyncResult["outcome"], number>> {
  const totals: Record<SeatSyncResult["outcome"], number> = { skipped: 0, revised: 0, approval_required: 0, failed: 0 };
  if (!(await paypalSeatSyncReady())) {
    if (!notReadyLogged) console.warn("[PaypalSeatSync] migration 0052 not applied yet; seat sync is off.");
    notReadyLogged = true;
    return totals;
  }
  const res = await db.execute(sql`
    SELECT id FROM companies
    WHERE paypal_subscription_id IS NOT NULL
      AND subscription_status IN ('active_paid', 'past_due', 'grace_period')
  `);
  for (const row of res.rows as Array<{ id: string }>) {
    const result = await syncPaypalSeatsForCompany(String(row.id), deps);
    totals[result.outcome]++;
    if (result.outcome === "failed") {
      console.warn(`[PaypalSeatSync] company=${result.companyId} failed: ${result.reason}`);
    }
  }
  return totals;
}

/**
 * Applies a quantity that PayPal reports on a verified webhook (for example
 * BILLING.SUBSCRIPTION.UPDATED after the subscriber approved a revision).
 */
export async function recordPaypalQuantityFromWebhook(companyId: string, quantity: string | number | null | undefined): Promise<void> {
  const value = Number(quantity);
  if (!Number.isFinite(value) || value <= 0) return;
  if (!(await paypalSeatSyncReady())) return;
  await db.execute(sql`
    UPDATE companies
    SET paypal_quantity = ${Math.floor(value)},
        paypal_pending_quantity = CASE WHEN paypal_pending_quantity = ${Math.floor(value)} THEN NULL ELSE paypal_pending_quantity END,
        paypal_revision_approve_url = CASE WHEN paypal_pending_quantity = ${Math.floor(value)} THEN NULL ELSE paypal_revision_approve_url END
    WHERE id = ${companyId}
  `);
}
