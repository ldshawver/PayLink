/**
 * Read-only integration API for Adiken's sister products (LUXit.app, MyOrder.fun).
 *
 * Auth: the tenant's existing product API key (pk_*), sent as `X-API-Key` or
 * `Authorization: Bearer pk_...`. Keys are looked up by SHA-256 hash only — the
 * legacy raw-key lookup used for e-sign credential blobs is deliberately NOT
 * accepted here. Every query is scoped to the key's company_id.
 *
 * What is exposed is a fixed allowlist per record type. Pay rates, SSNs, birth
 * dates, home addresses, bank details, tax ids and internal notes never leave
 * through this API.
 */
import crypto from "crypto";
import type { Request, Response, NextFunction } from "express";
import { and, asc, eq } from "drizzle-orm";
import { db } from "./db";
import { companies, customers, invoices, productApiKeys, workers } from "@shared/schema";
import { normalizeSubscriptionStatus } from "./subscription-status";

export const INTEGRATION_API_VERSION = "2026-12-17";
export const INTEGRATION_PAGE_MAX = 200;
export const INTEGRATION_PAGE_DEFAULT = 50;

/** Tenants in these states keep their data but lose API access until reactivated. */
const BLOCKED_STATUSES = new Set(["suspended", "cancelled", "trial_expired"]);

export function extractIntegrationKey(headers: Record<string, unknown>): string | null {
  const direct = headers["x-api-key"];
  if (typeof direct === "string" && direct.trim()) return direct.trim();
  const auth = headers["authorization"];
  if (typeof auth === "string") {
    const m = /^Bearer\s+(\S+)$/i.exec(auth.trim());
    if (m) return m[1];
  }
  return null;
}

export function hashIntegrationKey(rawKey: string): string {
  return crypto.createHash("sha256").update(rawKey).digest("hex");
}

export type KeyRow = { id: string; companyId: string; productName: string; isActive: boolean | null; revokedAt: Date | null; keyHash: string | null };

/** Pure: decide whether a looked-up key may use the API. */
export function evaluateIntegrationKey(
  key: KeyRow | undefined,
  companySubscriptionStatus: string | null | undefined,
): { ok: true } | { ok: false; status: number; code: string; message: string } {
  if (!key || !key.keyHash) return { ok: false, status: 401, code: "INVALID_KEY", message: "Invalid API key" };
  if (key.revokedAt || key.isActive === false) return { ok: false, status: 403, code: "KEY_DISABLED", message: "API key is disabled" };
  const status = normalizeSubscriptionStatus(companySubscriptionStatus);
  if (BLOCKED_STATUSES.has(status)) {
    return { ok: false, status: 403, code: "ACCOUNT_INACTIVE", message: "This MyPayLink account is not active" };
  }
  return { ok: true };
}

export function parsePage(query: Record<string, unknown>): { limit: number; offset: number } {
  const rawLimit = Number(Array.isArray(query.limit) ? query.limit[0] : query.limit);
  const rawOffset = Number(Array.isArray(query.offset) ? query.offset[0] : query.offset);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), INTEGRATION_PAGE_MAX) : INTEGRATION_PAGE_DEFAULT;
  const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? Math.min(Math.floor(rawOffset), 1_000_000) : 0;
  return { limit, offset };
}

type AnyRow = Record<string, any>;
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ?? null);

export function toIntegrationWorker(w: AnyRow) {
  return {
    id: w.id,
    firstName: w.firstName,
    lastName: w.lastName,
    email: w.workEmail || w.email || null,
    workerType: w.workerType ?? null,
    status: w.status ?? null,
    isActive: w.isActive ?? null,
    jobTitle: w.jobTitle ?? null,
    department: w.department ?? null,
    employeeNumber: w.employeeNumber ?? null,
    hireDate: w.hireDate ?? null,
    terminationDate: w.terminationDate ?? null,
  };
}

export function toIntegrationCustomer(c: AnyRow) {
  return {
    id: c.id,
    customerName: c.customerName,
    businessName: c.businessName ?? null,
    customerType: c.customerType ?? null,
    email: c.email ?? null,
    phone: c.phone ?? null,
    billingEmail: c.billingEmail ?? null,
    status: c.status ?? null,
    createdAt: iso(c.createdAt),
    updatedAt: iso(c.updatedAt),
  };
}

export function toIntegrationInvoice(i: AnyRow) {
  return {
    id: i.id,
    invoiceNumber: i.invoiceNumber,
    customerId: i.customerId ?? null,
    status: i.status,
    issueDate: i.issueDate ?? null,
    dueDate: i.dueDate ?? null,
    currency: i.currency ?? "USD",
    totalAmount: i.totalAmount ?? "0",
    amountPaid: i.amountPaid ?? "0",
    amountDue: i.amountDue ?? "0",
    sentAt: iso(i.sentAt),
    paidAt: iso(i.paidAt),
    voidedAt: iso(i.voidedAt),
  };
}

export interface IntegrationContext { companyId: string; keyId: string; productName: string }

/** Express middleware: authenticates the product key and sets req._integration. */
export async function requireIntegrationKey(req: Request, res: Response, next: NextFunction) {
  try {
    const raw = extractIntegrationKey(req.headers as Record<string, unknown>);
    if (!raw) return res.status(401).json({ code: "KEY_REQUIRED", message: "API key required" });
    const [key] = await db.select().from(productApiKeys).where(eq(productApiKeys.keyHash, hashIntegrationKey(raw)));
    let companyStatus: string | null = null;
    if (key) {
      const [co] = await db.select({ s: companies.subscriptionStatus }).from(companies).where(eq(companies.id, key.companyId));
      companyStatus = co?.s ?? null;
    }
    const verdict = evaluateIntegrationKey(key as KeyRow | undefined, companyStatus);
    if (!verdict.ok) return res.status(verdict.status).json({ code: verdict.code, message: verdict.message });
    await db.update(productApiKeys).set({ lastUsedAt: new Date() }).where(eq(productApiKeys.id, key!.id));
    (req as any)._integration = { companyId: key!.companyId, keyId: key!.id, productName: key!.productName } satisfies IntegrationContext;
    res.setHeader("X-MyPayLink-Api-Version", INTEGRATION_API_VERSION);
    next();
  } catch (e) {
    console.warn("[integration-api] auth failed:", e instanceof Error ? e.message : e);
    res.status(500).json({ code: "SERVER_ERROR", message: "Could not check API key" });
  }
}

export function integrationContext(req: Request): IntegrationContext {
  return (req as any)._integration as IntegrationContext;
}

export async function loadIntegrationAccount(companyId: string) {
  const [co] = await db.select().from(companies).where(eq(companies.id, companyId));
  if (!co) return null;
  const c = co as AnyRow;
  return {
    accountId: c.id,
    name: c.name ?? null,
    subscriptionStatus: normalizeSubscriptionStatus(c.subscriptionStatus),
    apiVersion: INTEGRATION_API_VERSION,
  };
}

export async function listIntegrationWorkers(companyId: string, page: { limit: number; offset: number }) {
  const rows = await db.select().from(workers).where(eq(workers.companyId, companyId)).orderBy(asc(workers.id)).limit(page.limit).offset(page.offset);
  return rows.map(toIntegrationWorker);
}

export async function listIntegrationCustomers(companyId: string, page: { limit: number; offset: number }) {
  const rows = await db.select().from(customers).where(eq(customers.companyId, companyId)).orderBy(asc(customers.id)).limit(page.limit).offset(page.offset);
  return rows.map(toIntegrationCustomer);
}

export async function listIntegrationInvoices(companyId: string, page: { limit: number; offset: number }, status?: string) {
  const where = status ? and(eq(invoices.companyId, companyId), eq(invoices.status, status)) : eq(invoices.companyId, companyId);
  const rows = await db.select().from(invoices).where(where).orderBy(asc(invoices.id)).limit(page.limit).offset(page.offset);
  return rows.map(toIntegrationInvoice);
}

