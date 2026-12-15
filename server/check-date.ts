/**
 * Dates printed on vendor / expense / contractor checks.
 *
 * Payroll checks print the payroll run's pay date. Vendor-style checks have no
 * run, so they print a check date: the date the payment was recorded (so a
 * reprint/replay shows the original issue date), or — for a preview with no
 * payment yet — today. "Today" is the calendar day in America/Los_Angeles, not
 * UTC, so a check cut in the evening Pacific time doesn't show tomorrow's date.
 */
export const CHECK_DATE_TIME_ZONE = "America/Los_Angeles";

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Calendar day (YYYY-MM-DD) of an instant in America/Los_Angeles. Defaults to now. */
export function checkDateYmd(at: Date | string | number | null | undefined = new Date()): string | null {
  if (at == null || at === "") return null;
  if (typeof at === "string" && YMD.test(at)) return at; // already a calendar day
  const d = at instanceof Date ? at : new Date(at);
  if (isNaN(d.getTime())) return null;
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: CHECK_DATE_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(d);
}

/** YYYY-MM-DD → MM/DD/YYYY, or null if it is not a valid calendar day. */
export function formatCheckDate(ymd: string | null | undefined): string | null {
  const m = typeof ymd === "string" ? YMD.exec(ymd.trim()) : null;
  if (!m) return null;
  const [, y, mo, da] = m;
  const probe = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(da)));
  if (probe.getUTCFullYear() !== Number(y) || probe.getUTCMonth() !== Number(mo) - 1 || probe.getUTCDate() !== Number(da)) return null;
  return `${mo}/${da}/${y}`;
}

/** The MM/DD/YYYY printed on a vendor check: checkDate, else today in Los Angeles. */
export function vendorCheckDisplayDate(checkDate: string | null | undefined, now: Date = new Date()): string {
  return formatCheckDate(checkDate) ?? formatCheckDate(checkDateYmd(now))!;
}

/**
 * Check date of a recorded payment row (expense_payments / contractor_payments):
 * the day it was issued (issued_at, else created_at), so a reprint or an
 * idempotent replay prints the original issue date, not the reprint date.
 */
export function paymentCheckDate(row: { issued_at?: unknown; created_at?: unknown } | null | undefined): string | null {
  if (!row) return null;
  return checkDateYmd((row.issued_at ?? row.created_at) as any);
}
