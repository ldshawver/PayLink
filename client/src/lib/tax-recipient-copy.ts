import { PDFDocument, PDFTextField } from "pdf-lib";

export type RecipientTaxForm = "1099-NEC" | "W-2";

/** Extract only the recipient page from an editable, reviewed IRS original. */
export async function extractTaxCopyB(bytes: ArrayBuffer | Uint8Array, kind: RecipientTaxForm) {
  const source = await PDFDocument.load(bytes);
  const form = source.getForm();
  const fields = form.getFields().filter((field): field is PDFTextField =>
    field instanceof PDFTextField && field.getName().includes(".CopyB[0]."));
  if (fields.some((field) => field.getName().includes(".CopyB_Bottom[0].") && field.getText()?.trim())) {
    throw new Error("Use only the top W-2 on Copy B. The bottom form must be empty to protect other employees’ information.");
  }
  const shapeMarker = kind === "W-2" ? ".BoxA_ReadOrder[0]." : ".CalendarYear[0].";
  const marker = fields.find((field) => field.getName().includes(shapeMarker));
  if (!marker || !marker.getText()?.trim()) {
    throw new Error("Upload the matching editable IRS form with Copy B filled in. The required identifier or year is missing.");
  }
  if (fields.filter((field) => field.getText()?.trim()).length < 4) {
    throw new Error("Copy B is incomplete. Fill in and review the recipient fields before downloading.");
  }
  const widgetPage = marker.acroField.getWidgets()[0]?.P();
  const pageIndex = source.getPages().findIndex((page) => page.ref === widgetPage);
  if (pageIndex < 0) throw new Error("Could not identify the recipient page in this IRS form.");
  form.flatten();
  const recipient = await PDFDocument.create();
  const [page] = await recipient.copyPages(source, [pageIndex]);
  recipient.addPage(page);
  return recipient.save();
}
