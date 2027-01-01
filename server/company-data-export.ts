/**
 * Whole-company data export ("download all my data") for tenant owners.
 *
 * Exports every table that has a company_id column, filtered to the caller's
 * company. Secrets are removed and identity / bank numbers are cut to their
 * last 4 characters, so the file is safe to store or hand to a new vendor.
 * Tables that only hold credentials or sessions are skipped entirely.
 */
import { sql } from "drizzle-orm";
import { db } from "./db";

export const EXPORT_ROW_CAP = 25_000;

/** Whole tables that only hold sessions, credentials or one-time tokens. */
const SKIP_TABLE_RE = /(^|_)(session|sessions|token|tokens|secret|secrets|otp|mfa|password|passwords|api_keys?|credentials?|webhook_configs?)(_|$)/i;

/** Columns removed entirely (value replaced with "[removed]"). A signing URL lets whoever holds it sign as that person. */
const SECRET_COL_RE = /(password|passcode|^pin$|_pin$|pin_hash|secret|token|api_key|key_hash|hmac|private_key|encrypted|cvv|cvc|otp|mfa|recovery|signature_data|signature_url|signing_url|raw_response|lookup_hash|^enc_|file_data|base64|blob)/i;

/** Columns cut to the last 4 characters. */
const LAST4_COL_RE = /(ssn|social_security|^tin$|_tin$|tax_id|taxpayer|ein$|itin|account_number|routing_number|bank_account$|bank_transit$|card_number|iban|national_id|passport|license_number|drivers_license)/i;

export function shouldSkipTable(table: string): boolean {
  return table === "companies" || SKIP_TABLE_RE.test(table);
}

export function maskExportValue(column: string, value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (SECRET_COL_RE.test(column)) return "[removed]";
  if (LAST4_COL_RE.test(column)) {
    const s = String(value).replace(/\s+/g, "");
    if (!s) return s;
    return s.length <= 4 ? "****" : `****${s.slice(-4)}`;
  }
  return value;
}

export function maskExportRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) out[k] = maskExportValue(k, v);
  return out;
}

export function maskCompanyRow(row: Record<string, unknown>): Record<string, unknown> {
  return maskExportRow(row);
}

export interface CompanyExport {
  format: "mypaylink-company-export";
  version: 1;
  exportedAt: string;
  companyId: string;
  company: Record<string, unknown> | null;
  tables: Record<string, Record<string, unknown>[]>;
  truncatedTables: string[];
  skippedTables: string[];
  notes: string[];
}

const ident = (name: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`unsafe table name: ${name}`);
  return sql.raw(`"${name}"`);
};

export async function buildCompanyExport(companyId: string, now = new Date()): Promise<CompanyExport> {
  const tablesRes = await db.execute(sql`
    SELECT DISTINCT table_name
    FROM information_schema.columns
    WHERE column_name = 'company_id' AND table_schema = 'public'
    ORDER BY table_name
  `);
  const names = (tablesRes.rows as Array<{ table_name: string }>).map((r) => r.table_name);

  const [companyRow] = (await db.execute(sql`SELECT * FROM companies WHERE id = ${companyId}`)).rows as Record<string, unknown>[];

  const tables: Record<string, Record<string, unknown>[]> = {};
  const truncatedTables: string[] = [];
  const skippedTables: string[] = [];
  for (const table of names) {
    if (shouldSkipTable(table)) { skippedTables.push(table); continue; }
    const rows = (await db.execute(sql`SELECT * FROM ${ident(table)} WHERE company_id = ${companyId} LIMIT ${EXPORT_ROW_CAP + 1}`)).rows as Record<string, unknown>[];
    if (rows.length === 0) continue;
    if (rows.length > EXPORT_ROW_CAP) { truncatedTables.push(table); rows.length = EXPORT_ROW_CAP; }
    tables[table] = rows.map(maskExportRow);
  }

  return {
    format: "mypaylink-company-export",
    version: 1,
    exportedAt: now.toISOString(),
    companyId,
    company: companyRow ? maskCompanyRow(companyRow) : null,
    tables,
    truncatedTables,
    skippedTables,
    notes: [
      "Secrets, passwords, PINs and tokens are removed.",
      "Social security, tax id, bank account and routing numbers show only their last 4 characters.",
      `Tables with more than ${EXPORT_ROW_CAP} rows are cut at that number and listed in truncatedTables.`,
    ],
  };
}
