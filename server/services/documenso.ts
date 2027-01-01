/**
 * Documenso Integration Service
 *
 * Server-side only integration with the Documenso v2 REST API. Secrets are read
 * from environment/Replit Secrets and are never returned to the browser.
 */
import crypto from "crypto";
import { assertNotDemo } from "../demo-guard";

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

export function getDocumensoBaseUrlInfo(): { apiBaseUrl: string; publicBaseUrl: string; source: string | null; configured: boolean } {
  const candidates: Array<[string, string | undefined]> = [
    ["DOCUMENSO_URL", process.env.DOCUMENSO_URL],
    ["MYPAYLINK_DOCUMENSO_BASE_URL", process.env.MYPAYLINK_DOCUMENSO_BASE_URL],
    ["DOCUMENSO_BASE_URL", process.env.DOCUMENSO_BASE_URL],
  ];
  const selected = candidates.find(([, value]) => !!value?.trim());
  if (!selected) return { apiBaseUrl: "", publicBaseUrl: "", source: null, configured: false };
  const normalized = normalizeBaseUrl(selected[1]!.trim());
  const publicBaseUrl = normalized.replace(/\/api\/v2$/, "");
  const apiBaseUrl = normalized.endsWith("/api/v2") ? normalized : `${normalized}/api/v2`;
  return { apiBaseUrl, publicBaseUrl, source: selected[0], configured: true };
}

function getBaseUrl(): string {
  const info = getDocumensoBaseUrlInfo();
  if (!info.configured) throw new Error("Documenso is not configured. Set DOCUMENSO_URL in environment settings.");
  return info.apiBaseUrl;
}

function getApiKey(): string {
  const key = (process.env.MYPAYLINK_DOCUMENSO_API_KEY || process.env.MyPayLink_DOCUMENSO_API_KEY || process.env.DOCUMENSO_API_KEY || "").trim();
  if (!key || key === "REPLIT_SECRET_ONLY") {
    throw new Error("Documenso is not configured. Set MYPAYLINK_DOCUMENSO_API_KEY in environment settings.");
  }
  return key;
}

export function isDocumensoEnabled(): boolean {
  return String(process.env.MYPAYLINK_DOCUMENSO_ENABLED || process.env.DOCUMENSO_ENABLED || "true").toLowerCase() !== "false";
}

export function validateDocumensoConfig(): { ok: boolean; message?: string; baseUrl: string; apiKeyConfigured?: boolean; webhookSecretConfigured?: boolean } {
  try {
    if (!isDocumensoEnabled()) return { ok: false, message: "Documenso signing is disabled", baseUrl: getDocumensoBaseUrlInfo().apiBaseUrl, apiKeyConfigured: false, webhookSecretConfigured: !!(process.env.DOCUMENSO_WEBHOOK_SECRET || process.env.MYPAYLINK_DOCUMENSO_WEBHOOK_SECRET) };
    getApiKey();
    const baseInfo = getDocumensoBaseUrlInfo();
    if (!baseInfo.configured) throw new Error("Documenso is not configured. Set DOCUMENSO_URL in environment settings.");
    return { ok: true, baseUrl: baseInfo.apiBaseUrl, apiKeyConfigured: true, webhookSecretConfigured: !!(process.env.DOCUMENSO_WEBHOOK_SECRET || process.env.MYPAYLINK_DOCUMENSO_WEBHOOK_SECRET) };
  } catch (error: any) {
    const baseInfo = getDocumensoBaseUrlInfo();
    return { ok: false, message: error?.message || "Documenso configuration is invalid", baseUrl: baseInfo.apiBaseUrl, apiKeyConfigured: false, webhookSecretConfigured: !!(process.env.DOCUMENSO_WEBHOOK_SECRET || process.env.MYPAYLINK_DOCUMENSO_WEBHOOK_SECRET) };
  }
}

async function parseResponse(res: Response): Promise<any> {
  const contentType = res.headers.get("content-type") || "";
  if (contentType.includes("application/json")) return res.json();
  return res.text();
}

export class DocumensoApiError extends Error {
  status: number;
  code?: string | null;
  body: any;
  requestId?: string | null;
  endpoint: string;
  method: string;
  timestamp: string;

  constructor(method: string, endpoint: string, status: number, body: any, requestId?: string | null) {
    const message = typeof body === "string" ? body : (body?.message || body?.error || body?.code || JSON.stringify(body));
    super(`Documenso API ${method} ${endpoint} failed with ${status}: ${message}`);
    this.name = "DocumensoApiError";
    this.method = method;
    this.endpoint = endpoint;
    this.status = status;
    this.code = typeof body === "object" ? (body?.code || body?.errorCode || body?.error) : null;
    this.body = body;
    this.requestId = requestId || null;
    this.timestamp = new Date().toISOString();
  }
}

export function serializeDocumensoError(error: any) {
  return {
    httpStatus: error?.status || null,
    errorCode: error?.code || null,
    errorMessage: error?.message || "Documenso request failed",
    responseBody: error?.body ?? null,
    requestId: error?.requestId || null,
    timestamp: error?.timestamp || new Date().toISOString(),
  };
}

/** A Documenso call that hangs longer than this fails; for a create, the caller must treat that as "outcome unknown". */
export const DOCUMENSO_TIMEOUT_MS = 30_000;
async function apiJson<T = any>(method: string, endpoint: string, body?: any): Promise<T> {
  assertNotDemo("E-signature (Documenso)");
  const res = await fetch(`${getBaseUrl()}${endpoint}`, {
    method,
    signal: AbortSignal.timeout(DOCUMENSO_TIMEOUT_MS),
    headers: {
      Authorization: getApiKey(),
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await parseResponse(res).catch(() => "");
    throw new DocumensoApiError(method, endpoint, res.status, err, res.headers.get("x-request-id") || res.headers.get("x-correlation-id"));
  }
  return parseResponse(res) as Promise<T>;
}

export interface DocumensoRecipient {
  name: string;
  email: string;
  role?: "SIGNER" | "VIEWER" | "APPROVER" | "CC" | string;
  routingOrder?: number;
}

export interface DocumensoField {
  identifier?: number | string;
  type: "SIGNATURE" | "INITIALS" | "NAME" | "EMAIL" | "DATE" | "TEXT" | "NUMBER" | "CHECKBOX" | "RADIO" | "DROPDOWN" | string;
  page?: number;
  positionX?: number;
  positionY?: number;
  width?: number;
  height?: number;
}

export interface CreateDocumensoDocumentOptions {
  title: string;
  pdfBuffer: Buffer;
  recipients: DocumensoRecipient[];
  metadata?: Record<string, string>;
  subject?: string;
  message?: string;
  returnUrl?: string;
  fields?: DocumensoField[];
}

export interface DocumensoDocumentResult {
  documentId: string;
  status: string;
  signingLinks: Array<{ id?: string | null; name: string; email: string; signingUrl?: string; token?: string; status?: string }>;
  auditUrl?: string;
  rawResponse: any;
}

function defaultFieldsForRecipient(index: number): DocumensoField[] {
  const y = Math.max(72, 82 - index * 8);
  return [
    { identifier: 0, type: "SIGNATURE", page: 1, positionX: 10, positionY: y, width: 28, height: 6 },
    { identifier: 0, type: "DATE", page: 1, positionX: 44, positionY: y, width: 18, height: 4 },
  ];
}

function mapDocumensoStatus(status: string | undefined | null): string {
  const s = String(status || "draft").toUpperCase();
  if (s === "PENDING") return "sent";
  if (s === "COMPLETED") return "completed";
  if (s === "REJECTED") return "rejected";
  if (s === "VOIDED" || s === "DELETED") return "voided";
  if (s === "DRAFT") return "draft";
  return s.toLowerCase();
}

export function toLocalDocumensoStatus(status: string | undefined | null): string {
  return mapDocumensoStatus(status);
}

export type DocumensoSigningLink = { id: string | null; name: string; email: string; signingUrl?: string; token?: string; status?: string };

/**
 * Build the caller-facing signingLinks list from two Documenso sources:
 *   - `distributed` (POST /envelope/distribute) — authoritative for token + signingUrl
 *   - `created`     (POST /envelope/create)     — authoritative for recipient `id`
 *
 * The recipient `id` is what MyPayLink persists (documenso_recipient_ids /
 * contract_signers.documenso_recipient_id) and later uses to resync signer
 * status and regenerate signing links. If `distribute` returns recipients
 * WITHOUT ids (or returns none at all), we must not silently drop them — merge
 * by email so every recipient keeps its id.
 *
 * Pure: no network, no side effects. Exported for direct testing.
 */
export function mergeDocumensoRecipientSources(
  distributedRecipients: any[] | null | undefined,
  createdRecipients: any[] | null | undefined,
): DocumensoSigningLink[] {
  const publicBase = getDocumensoBaseUrlInfo().publicBaseUrl;
  const norm = (e: any) => String(e || "").trim().toLowerCase();
  const idOf = (r: any) => (r?.id != null ? String(r.id) : r?.recipientId != null ? String(r.recipientId) : null);

  const createdById = new Map<string, any>();
  for (const r of createdRecipients || []) {
    const key = norm(r?.email);
    if (key) createdById.set(key, r);
  }

  const dist = Array.isArray(distributedRecipients) ? distributedRecipients : [];
  const seen = new Set<string>();
  const links: DocumensoSigningLink[] = dist.map((r: any) => {
    const email = r?.email || "";
    const fromCreate = createdById.get(norm(email));
    seen.add(norm(email));
    const token = r?.token ?? fromCreate?.token ?? undefined;
    return {
      id: idOf(r) ?? idOf(fromCreate),
      name: r?.name || fromCreate?.name || "",
      email,
      signingUrl: r?.signingUrl || fromCreate?.signingUrl || (token ? `${publicBase}/sign/${token}` : undefined),
      token,
      status: r?.signingStatus || r?.status || fromCreate?.status,
    };
  });

  // Recipients that `create` knew about but `distribute` didn't echo back.
  for (const r of createdRecipients || []) {
    if (seen.has(norm(r?.email))) continue;
    const token = r?.token ?? undefined;
    links.push({
      id: idOf(r),
      name: r?.name || "",
      email: r?.email || "",
      signingUrl: r?.signingUrl || (token ? `${publicBase}/sign/${token}` : undefined),
      token,
      status: r?.signingStatus || r?.status,
    });
  }

  return links;
}

export async function createDocumensoDocument({
  title,
  pdfBuffer,
  recipients,
  metadata,
  subject,
  message,
  returnUrl,
  fields,
}: CreateDocumensoDocumentOptions): Promise<DocumensoDocumentResult> {
  if (!recipients.length) throw new Error("At least one Documenso recipient is required");

  const payload = {
    type: "DOCUMENT",
    title,
    externalId: metadata?.externalId,
    visibility: "EVERYONE",
    recipients: recipients.map((recipient, index) => ({
      email: recipient.email,
      name: recipient.name,
      role: recipient.role || "SIGNER",
      signingOrder: recipient.routingOrder ?? index + 1,
      fields: fields?.length ? fields : defaultFieldsForRecipient(index),
    })),
    meta: {
      subject: subject || `Please sign: ${title}`,
      message: message || `Please review and sign ${title}.`,
      redirectUrl: returnUrl,
      timezone: "America/New_York",
    },
    metadata,
  };

  const form = new FormData();
  form.append("payload", JSON.stringify(payload));
  form.append("files", new Blob([pdfBuffer], { type: "application/pdf" }), `${title.replace(/[^a-z0-9._-]+/gi, "-") || "document"}.pdf`);

  assertNotDemo("E-signature (Documenso)");
  const createRes = await fetch(`${getBaseUrl()}/envelope/create`, {
    method: "POST",
    headers: { Authorization: getApiKey(), Accept: "application/json" },
    body: form,
  });
  if (!createRes.ok) {
    const err = await parseResponse(createRes).catch(() => "");
    throw new Error(`Documenso create failed with ${createRes.status}: ${typeof err === "string" ? err : JSON.stringify(err)}`);
  }
  const created = await parseResponse(createRes);
  const documentId = String(created?.id || created?.envelopeId || created?.documentId || "");
  if (!documentId) throw new Error(`Documenso returned no document id: ${JSON.stringify(created)}`);

  const distributed = await apiJson<any>("POST", "/envelope/distribute", {
    envelopeId: documentId,
    meta: payload.meta,
  }).catch(async (error) => {
    // The caller records this as not sent and may retry with a new document. Withdraw this one, in case
    // it did go out and only the answer was lost, so a signer never has two live requests.
    await voidDocumensoDocument(documentId).catch((e: any) => console.warn(`[Documenso] could not withdraw undelivered envelope ${documentId}:`, e?.message || e));
    throw error;
  });

  return {
    documentId,
    status: mapDocumensoStatus(distributed?.status || distributed?.envelope?.status || "PENDING"),
    // `/envelope/distribute` normally returns `recipients` with id + token +
    // signingUrl. When it doesn't (partial response, older Documenso), fall
    // back to the recipients from `/envelope/create` — those always carry the
    // recipient `id`, which is what the caller persists as
    // documenso_signature_requests.documenso_recipient_ids and
    // contract_signers.documenso_recipient_id. Losing the id here is what made
    // later status/resync lookups fail ("recipient IDs missing").
    signingLinks: mergeDocumensoRecipientSources(distributed?.recipients, created?.recipients),
    auditUrl: `${getBaseUrl()}/envelope/${documentId}/audit-log`,
    rawResponse: { created, distributed },
  };
}

export async function getDocumensoDocument(documentId: string) {
  const doc = await apiJson<any>("GET", `/envelope/${encodeURIComponent(documentId)}`);
  return {
    id: String(doc?.id || documentId),
    status: mapDocumensoStatus(doc?.status),
    recipients: (doc?.recipients || []).map((r: any) => ({
      id: r.id,
      token: r.token,
      name: r.name || "",
      email: r.email || "",
      role: r.role,
      status: r.signingStatus || r.status || "pending",
      signedAt: r.signedAt || r.signed_at,
      signingUrl:
        r.signingUrl ??
        (r.token
          ? `${getDocumensoBaseUrlInfo().publicBaseUrl}/sign/${r.token}`
          : undefined),
    })),
    envelopeItems: doc?.envelopeItems || [],
    rawResponse: doc,
  };
}

export async function downloadCompletedDocumensoPdf(documentId: string): Promise<Buffer | null> {
  const doc = await getDocumensoDocument(documentId);
  if (doc.status !== "completed") return null;
  const itemId = doc.envelopeItems?.[0]?.id;
  const endpoint = itemId ? `/envelope/item/${encodeURIComponent(String(itemId))}/download` : `/document/${encodeURIComponent(documentId)}/download`;
  const res = await fetch(`${getBaseUrl()}${endpoint}`, {
    method: "GET",
    headers: { Authorization: getApiKey(), Accept: "application/pdf" },
  });
  if (!res.ok) {
    if (res.status === 404 || res.status === 400) return null;
    throw new Error(`Documenso PDF download failed with ${res.status}: ${await res.text()}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

export async function downloadDocumensoAuditTrail(documentId: string): Promise<any> {
  return apiJson<any>("GET", `/envelope/${encodeURIComponent(documentId)}/audit-log`);
}

export async function voidDocumensoDocument(documentId: string): Promise<void> {
  await apiJson("POST", "/envelope/delete", { envelopeId: documentId });
}

export const DOCUMENSO_RESEND_REQUEST_CONTRACT = {
  method: "POST",
  endpoint: "/envelope/redistribute",
  bodyShape: "{ envelopeId: documentId }",
  includesRecipientIdentifiers: false,
} as const;

export async function resendDocumensoDocument(documentId: string): Promise<DocumensoDocumentResult> {
  const res = await apiJson<any>(DOCUMENSO_RESEND_REQUEST_CONTRACT.method, DOCUMENSO_RESEND_REQUEST_CONTRACT.endpoint, { envelopeId: documentId });
  return {
    documentId,
    status: mapDocumensoStatus(res?.status || "PENDING"),
    signingLinks: (res?.recipients || []).map((r: any) => ({
      id: r.id != null ? String(r.id) : null,
      name: r.name || "",
      email: r.email || "",
      signingUrl:
        r.signingUrl ??
        (r.token
          ? `${getDocumensoBaseUrlInfo().publicBaseUrl}/sign/${r.token}`
          : undefined),
      token: r.token || null,
      status: r.signingStatus || r.status,
    })),
    auditUrl: `${getBaseUrl()}/envelope/${documentId}/audit-log`,
    rawResponse: res,
  };
}

export async function sendDocumentForSignature(options: CreateDocumensoDocumentOptions): Promise<DocumensoDocumentResult> {
  return createDocumensoDocument(options);
}

export async function getDocumentStatus(documentId: string) {
  return getDocumensoDocument(documentId);
}

export async function downloadCompletedDocument(documentId: string) {
  return downloadCompletedDocumensoPdf(documentId);
}

export async function voidDocument(documentId: string) {
  return voidDocumensoDocument(documentId);
}

export function verifyWebhookSignature(rawBody: Buffer, signature: string, secret: string): boolean {
  if (!secret) return false;
  if (!signature) return false;
  try {
    const hmac = crypto.createHmac("sha256", secret);
    hmac.update(rawBody);
    const expectedHex = hmac.digest("hex");
    const normalized = signature.replace(/^sha256=/, "");
    const expected = Buffer.from(expectedHex);
    const actual = Buffer.from(normalized);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function verifyWebhookSecret(headers: Record<string, string | string[] | undefined>, rawBody: Buffer): boolean {
  const secret = (process.env.DOCUMENSO_WEBHOOK_SECRET || process.env.MYPAYLINK_DOCUMENSO_WEBHOOK_SECRET || "").trim();
  if (!secret) return false;
  const headerSecret = headers["x-documenso-secret"] || headers["x-webhook-secret"];
  const signature = headers["x-documenso-signature"] || headers["documenso-signature"];
  const headerValue = Array.isArray(headerSecret) ? headerSecret[0] : headerSecret;
  if (headerValue) {
    const expected = Buffer.from(secret);
    const actual = Buffer.from(headerValue);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  }
  const sigValue = Array.isArray(signature) ? signature[0] : signature;
  return verifyWebhookSignature(rawBody, sigValue || "", secret);
}

export function logDocumensoConfig(): void {
  console.log("[Documenso] Configuration check:");
  const config = validateDocumensoConfig();
  console.log(`  API Key:        ${config.apiKeyConfigured ? "configured" : "MISSING — e-signature disabled"}`);
  console.log(`  Webhook Secret: ${config.webhookSecretConfigured ? "configured" : "MISSING — webhooks rejected"}`);
  console.log(`  Base URL:       ${getBaseUrl()}`);
}

// ── Template-based documents (contractor onboarding) ─────────────────────────
// Creates a document from a Documenso TEMPLATE configured per company (never a
// hard-coded id) and, when `distribute` is true, lets Documenso email the
// signer. Only the template id, the template's recipient slot and the signer's
// name + email are sent — no field values, no tax data.
export interface TemplateDocumentRequest {
  templateId: string;
  /**
   * Our reference for this send (stored by Documenso on the document). It lets a
   * send whose response was lost be found again instead of created twice.
   */
  externalId?: string;
  /** signingOrder is honoured when the template has sequential signing turned on. */
  recipients: Array<{ templateRecipientId: string | null; name: string; email: string; signingOrder?: number }>;
  distribute: boolean;
  /**
   * Values for template fields, by template field id. Only non-tax company or
   * contact values (e.g. the W-9 requester's name and address) — never a TIN.
   */
  /** `label` is ours (for matching); it is NOT sent, so the signer still sees the template's own label. */
  prefillFields?: Array<{ id: string; type: string; value: string; label?: string }>;
  /** Where Documenso sends each signer after signing. */
  returnUrl?: string;
}
export interface TemplateDocumentResult {
  documentId: string;
  recipients: Array<{ id: string | null; email: string; signingUrl?: string }>;
}
const asApiId = (v: string) => (/^\d+$/.test(v) ? Number(v) : v);
export async function createDocumentFromDocumensoTemplate(req: TemplateDocumentRequest): Promise<TemplateDocumentResult> {
  if (!req.recipients.length) throw new Error("At least one Documenso recipient is required");
  const doc = await apiJson<any>("POST", "/template/use", {
    templateId: asApiId(req.templateId),
    ...(req.externalId ? { externalId: req.externalId } : {}),
    recipients: req.recipients.map((r) => ({
      ...(r.templateRecipientId ? { id: asApiId(r.templateRecipientId) } : {}),
      email: r.email,
      name: r.name,
      ...(r.signingOrder ? { signingOrder: r.signingOrder } : {}),
    })),
    ...(req.prefillFields?.length
      ? { prefillFields: req.prefillFields.map((f) => ({ id: asApiId(f.id), type: f.type, value: f.value })) }
      : {}),
    distributeDocument: req.distribute,
    ...(req.returnUrl ? { override: { redirectUrl: req.returnUrl } } : {}),
  });
  // /template/use answers with the legacy numeric `id` AND the `envelopeId`; every later
  // lookup (status, signing link, signed PDF) is GET /envelope/{envelopeId}, so keep that.
  const documentId = String(doc?.envelopeId ?? doc?.id ?? doc?.documentId ?? "");
  if (!documentId) throw new DocumensoApiError("POST", "/template/use", 502, "no document id in response", null);
  const publicBase = getDocumensoBaseUrlInfo().publicBaseUrl;
  return {
    documentId,
    recipients: (doc?.recipients || []).map((r: any) => ({
      id: r?.id != null ? String(r.id) : null,
      email: String(r?.email || ""),
      signingUrl: r?.signingUrl ?? (r?.token ? `${publicBase}/sign/${r.token}` : undefined),
    })),
  };
}

/**
 * A Documenso field reduced to what PayLink needs to match it by LABEL. The
 * value (`customText`) is only present on documents, never on templates, and
 * callers must never log it.
 */
export interface DocumensoLabelledField {
  id: string; type: string; label: string; recipientId: string | null; value: string | null; inserted: boolean;
}
function toLabelledField(f: any): DocumensoLabelledField | null {
  const label = String(f?.fieldMeta?.label ?? f?.label ?? "").trim();
  if (f?.id == null || !label) return null;
  return {
    id: String(f.id), type: String(f.type ?? "").toLowerCase(), label,
    recipientId: f.recipientId != null ? String(f.recipientId) : null,
    value: typeof f.customText === "string" && f.customText.length ? f.customText : null,
    inserted: !!f.inserted,
  };
}

/** Labelled fields of a TEMPLATE (to resolve `paylink.*` prefill labels to field ids at send time). */
export async function getDocumensoTemplateFields(templateId: string): Promise<DocumensoLabelledField[]> {
  const t = await apiJson<any>("GET", `/template/${encodeURIComponent(templateId)}`);
  return (t?.fields || []).map(toLabelledField).filter(Boolean) as DocumensoLabelledField[];
}

/** Labelled fields of a DOCUMENT, with the values signers entered. */
export async function getDocumensoDocumentFields(documentId: string): Promise<DocumensoLabelledField[]> {
  const d = await apiJson<any>("GET", `/envelope/${encodeURIComponent(documentId)}`);
  return (d?.fields || []).map(toLabelledField).filter(Boolean) as DocumensoLabelledField[];
}

/**
 * A template's signing setup, to check a mapping before it is used: whether
 * signing is sequential, and each recipient slot's id, role and position.
 * Names and emails of the template's placeholder recipients are not returned.
 */
export interface DocumensoTemplateSetup {
  id: string; title: string; signingOrder: "SEQUENTIAL" | "PARALLEL" | null;
  recipients: Array<{ id: string; role: string; signingOrder: number | null }>;
  fields: DocumensoLabelledField[];
}
export async function getDocumensoTemplateSetup(templateId: string): Promise<DocumensoTemplateSetup> {
  const t = await apiJson<any>("GET", `/template/${encodeURIComponent(templateId)}`);
  const order = String(t?.templateMeta?.signingOrder ?? "").toUpperCase();
  return {
    id: String(t?.id ?? templateId), title: String(t?.title ?? ""),
    signingOrder: order === "SEQUENTIAL" || order === "PARALLEL" ? (order as "SEQUENTIAL" | "PARALLEL") : null,
    recipients: (t?.recipients || []).filter((r: any) => r?.id != null).map((r: any) => ({
      id: String(r.id), role: String(r.role ?? "").toUpperCase(),
      signingOrder: Number.isFinite(Number(r.signingOrder)) && r.signingOrder != null ? Number(r.signingOrder) : null,
    })),
    fields: (t?.fields || []).map(toLabelledField).filter(Boolean) as DocumensoLabelledField[],
  };
}

/**
 * Find the document a template send created, by the externalId we gave it.
 * Looks only at documents from that template, newest first, back to `since`.
 * Returns null when Documenso has no such document; throws if Documenso cannot
 * be asked (the caller must then keep treating the send as unknown).
 */
export async function findDocumensoDocumentByExternalId(args: { templateId: string; externalId: string; since: Date; maxPages?: number }): Promise<{ documentId: string } | null> {
  const floor = args.since.getTime() - 10 * 60 * 1000;
  for (let page = 1; page <= (args.maxPages ?? 5); page++) {
    const q = new URLSearchParams({ templateId: args.templateId, page: String(page), perPage: "50", orderByColumn: "createdAt", orderByDirection: "desc" });
    const r = await apiJson<any>("GET", `/document?${q}`);
    const items: any[] = Array.isArray(r?.data) ? r.data : [];
    const hit = items.find((d) => d?.externalId === args.externalId);
    if (hit) return { documentId: String(hit.envelopeId ?? hit.id) };
    const oldest = items.length ? Date.parse(items[items.length - 1]?.createdAt ?? "") : NaN;
    if (!items.length || (Number.isFinite(oldest) && oldest < floor) || page >= Number(r?.totalPages ?? page)) return null;
  }
  return null;
}
