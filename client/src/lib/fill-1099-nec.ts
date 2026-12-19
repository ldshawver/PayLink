import { PDFCheckBox, PDFDocument, PDFTextField } from "pdf-lib";

export const NEC_FIELDS = [
  ["Payer name", true], ["Payer street address", true], ["Payer suite", false],
  ["Payer city", true], ["Payer phone", true], ["Payer state or province", true],
  ["Payer country", false], ["Payer ZIP or postal code", true], ["Payer TIN", true],
  ["Recipient TIN", true], ["Recipient name", true], ["Recipient street address", true],
  ["Recipient apartment", false], ["Recipient city", true], ["Recipient state or province", true],
  ["Recipient country", false], ["Recipient ZIP or postal code", true], ["Account number", false],
  ["1a Nonemployee compensation", true, "money"], ["1b Cash tips", false, "money"],
  ["1c TTOC", false], ["1c TTOC (second code)", false], ["1d Overtime compensation", false, "money"],
  ["3 Excess golden parachute payments", false, "money"], ["4 Federal income tax withheld", false, "money"],
  ["5 State tax withheld (first state)", false, "money"], ["5 State tax withheld (second state)", false, "money"],
  ["6 State and payer state number (first state)", false], ["6 State and payer state number (second state)", false],
  ["7 State income (first state)", false, "money"], ["7 State income (second state)", false, "money"],
] as const;

const VERIFIED_TEMPLATE = "68a8f00078be6dd6a4912cc4209df317b31840d5fe19560222d39df9f2f7ff49";

/**
 * Fills Copy B of the 2026 IRS Form 1099-NEC.
 * `truncateRecipientTin`: show only the last four digits of the recipient's TIN
 * (IRS permits a truncated TIN on the recipient's statement). Used for the copy
 * posted to the contractor's login, so the full TIN is not stored again.
 */
export async function fill2026NecCopyB(bytes: ArrayBuffer, input: FormData, opts: { truncateRecipientTin?: boolean } = {}) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  if (Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("") !== VERIFIED_TEMPLATE) {
    throw new Error("Choose the original IRS Form 1099-NEC PDF for the supported December 2026 revision.");
  }
  if (input.get("reviewed") !== "on") throw new Error("Confirm that you reconciled the payment amounts and reviewed the payer and recipient details.");
  const source = await PDFDocument.load(bytes);
  const form = source.getForm();
  const fields = form.getFields().filter((field) => field.getName().includes(".CopyB[0]."));
  function textField(index: number) {
    const field = fields.find((item) => item.getName().endsWith(`.f2_${index}[0]`));
    if (!(field instanceof PDFTextField)) throw new Error("The recipient form is missing an expected field.");
    return field;
  }
  textField(1).setText("2026");
  for (const [index, [label, required, format]] of NEC_FIELDS.entries()) {
    const value = String(input.get(`field-${index}`) ?? "").trim();
    if (!value) {
      if (required) throw new Error(`${label} is required.`);
      continue;
    }
    if (format === "money" && !/^\d{1,10}(\.\d{1,2})?$/.test(value)) {
      throw new Error(`${label} must be a nonnegative dollar amount with up to two decimal places.`);
    }
    if ((index === 8 || index === 9) && !/^\d{9}$/.test(value.replace(/-/g, ""))) {
      throw new Error(`${label} must contain nine digits.`);
    }
    const shown = index === 9 && opts.truncateRecipientTin ? `***-**-${value.replace(/-/g, "").slice(-4)}` : value;
    const field = textField(index + 2);
    const maxLength = field.getMaxLength();
    if (maxLength !== undefined && shown.length > maxLength) {
      throw new Error(`${label} must be ${maxLength} characters or fewer.`);
    }
    field.setText(format === "money" ? Number(value).toFixed(2) : shown);
  }
  if (input.get("directSales") === "on") {
    const checkbox = fields.find((field) => field.getName().endsWith(".c1_3[0]"));
    if (!(checkbox instanceof PDFCheckBox)) throw new Error("The recipient form is missing the direct sales checkbox.");
    checkbox.check();
  }
  const pageRef = textField(1).acroField.getWidgets()[0]?.P();
  const pageIndex = source.getPages().findIndex((page) => page.ref === pageRef);
  if (pageIndex < 0) throw new Error("Could not identify the recipient page.");
  form.flatten();
  const recipient = await PDFDocument.create();
  const [page] = await recipient.copyPages(source, [pageIndex]);
  recipient.addPage(page);
  return recipient.save();
}
