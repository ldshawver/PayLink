import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { apiRequest, getCsrfToken } from "@/lib/queryClient";

const TEMPLATE = new URL("../assets/irs-1099-nec-2026.pdf", import.meta.url).href;
const ALL = "all-contractors";

interface Contractor { id: string; firstName: string; lastName: string }
interface PreparedForm {
  workerId: string;
  name: string;
  payroll: string;
  invoices: string;
  compensation: string;
  unverified: string;
  fields?: Record<string, string | null>;
  pending?: boolean;
}

function downloadFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function csvCell(value: string) {
  const safe = /^[\s]*[=+@-]/.test(value) ? "'" + value : value;
  return '"' + safe.replace(/"/g, '""') + '"';
}

export function TaxRecipientDownload({ companyId, contractors }: {
  companyId: string; contractors: Contractor[];
}) {
  const [contractorId, setContractorId] = useState("");
  const [period, setPeriod] = useState("annual");
  const [prepared, setPrepared] = useState<PreparedForm[]>([]);
  const [issues, setIssues] = useState<string[]>([]);
  const [reviewed, setReviewed] = useState(false);
  const [postToPortal, setPostToPortal] = useState(false);
  const [posted, setPosted] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [w2Error, setW2Error] = useState("");
  const annual = period === "annual";
  const exportable = annual ? prepared.filter(row => row.fields && !row.pending) : prepared;

  function clearPreview() {
    setPrepared([]);
    setIssues([]);
    setReviewed(false);
    setPosted([]);
  }

  async function prepare() {
    if (!companyId || !contractorId || busy) return;
    const selected = contractorId === ALL ? contractors : contractors.filter(worker => worker.id === contractorId);
    if (!selected.length) return;
    clearPreview();
    setBusy(true);
    const rows: PreparedForm[] = [];
    const skipped: string[] = [];
    try {
      for (const worker of selected) {
        const name = [worker.firstName, worker.lastName].join(" ");
        try {
          const response = await apiRequest("POST", "/api/tax-wizard/1099-nec/prepare", {
            companyId, workerId: worker.id, year: 2026, ...(annual ? {} : { quarter: Number(period) }),
          });
          const row = await response.json() as PreparedForm;
          rows.push({
            ...row, workerId: worker.id, name,
            compensation: row.compensation ?? row.fields?.[18] ?? "0",
            unverified: row.unverified ?? "0",
          });
          if (annual && row.pending) skipped.push(`${name}: review unverified payroll before issuing.`);
        } catch (failure) {
          skipped.push(`${name}: ${failure instanceof Error ? failure.message : "Could not load records."}`);
        }
      }
      setPrepared(rows);
      setIssues(skipped);
    } finally {
      setBusy(false);
    }
  }

  async function download(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!exportable.length || busy || (annual && !reviewed)) return;
    setBusy(true);
    try {
      if (!annual) {
        const rows = [
          ["Contractor", "Quarter", "Confirmed payroll", "Reportable invoice payments", "Confirmed compensation", "Unverified payroll"],
          ...prepared.map(row => [row.name, `2026 Q${period}`, row.payroll, row.invoices, row.compensation, row.unverified]),
        ];
        downloadFile(new Blob([rows.map(row => row.map(csvCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }),
          `2026-Q${period}-contractor-compensation.csv`);
        return;
      }
      const template = await fetch(TEMPLATE);
      if (!template.ok) throw new Error("Could not load the IRS template. Try again.");
      const bytes = await template.arrayBuffer();
      const [{ fill2026NecCopyB }, { PDFDocument }] = await Promise.all([import("@/lib/fill-1099-nec"), import("pdf-lib")]);
      const bundle = await PDFDocument.create();
      const forPortal: { row: PreparedForm; pdf: Uint8Array }[] = [];
      for (const row of exportable) {
        if (!row.fields) throw new Error("A recipient record is missing. Reload the preview.");
        const input = new FormData();
        input.set("reviewed", "on");
        for (const [index, value] of Object.entries(row.fields)) if (value) input.set(`field-${index}`, value);
        const pdf = await PDFDocument.load(await fill2026NecCopyB(bytes, input));
        const [page] = await bundle.copyPages(pdf, [0]);
        bundle.addPage(page);
        // The contractor's own copy shows only the last four digits of their TIN.
        if (postToPortal) forPortal.push({ row, pdf: await fill2026NecCopyB(bytes, input, { truncateRecipientTin: true }) });
      }
      const done: string[] = [];
      const failed: string[] = [];
      for (const { row, pdf } of forPortal) {
        const body = new FormData();
        body.set("companyId", companyId);
        body.set("workerId", row.workerId);
        body.set("year", "2026");
        body.set("file", new Blob([new Uint8Array(pdf)], { type: "application/pdf" }), "1099-nec.pdf");
        const response = await fetch("/api/tax-wizard/1099-nec/issue", {
          method: "POST", credentials: "include", headers: { "x-csrf-token": getCsrfToken() ?? "" }, body,
        });
        if (response.ok) done.push(row.name);
        else {
          const json = await response.json().catch(() => ({}));
          failed.push(`${row.name}: ${json?.message || "Could not post the form to the contractor."}`);
        }
      }
      setPosted(done);
      if (failed.length) setIssues(failed);
      downloadFile(new Blob([new Uint8Array(await bundle.save())], { type: "application/pdf" }),
        exportable.length === 1 ? "2026-1099-NEC-Copy-B.pdf" : "2026-1099-NEC-Copy-B-admin-bundle.pdf");
    } catch (failure) {
      setIssues([failure instanceof Error ? failure.message : "Unable to prepare the download."]);
    } finally {
      setBusy(false);
    }
  }

  async function downloadW2() {
    if (!file || busy) return;
    setW2Error("");
    setBusy(true);
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error("Choose a W-2 PDF under 10 MB.");
      const { extractTaxCopyB } = await import("@/lib/tax-recipient-copy");
      const bytes = await extractTaxCopyB(await file.arrayBuffer(), "W-2");
      downloadFile(new Blob([new Uint8Array(bytes)], { type: "application/pdf" }), "W-2-recipient-copy-b.pdf");
    } catch {
      setW2Error("Use an editable IRS W-2 PDF with the top Copy B completed and the bottom form empty.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-3 rounded-lg border p-4" aria-label="Tax form downloads">
      <details className="rounded border p-3">
        <summary className="cursor-pointer font-medium">2026 Form 1099-NEC and quarterly compensation</summary>
        <form className="mt-3 space-y-3" onSubmit={download}>
          {!companyId && <p className="text-sm text-muted-foreground">Select the payer company in the Tax Wizard.</p>}
          <label className="grid gap-1 text-sm">Period
            <select className="rounded border bg-background p-2" value={period} disabled={busy}
              onChange={event => { setPeriod(event.target.value); clearPreview(); }} data-testid="select-nec-period">
              <option value="annual">Annual · Copy B PDF</option>
              {[1, 2, 3, 4].map(quarter => <option key={quarter} value={quarter}>Q{quarter} · Compensation CSV</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm">Contractor
            <select className="rounded border bg-background p-2" value={contractorId} disabled={busy || !companyId}
              onChange={event => { setContractorId(event.target.value); clearPreview(); }} data-testid="select-nec-contractor">
              <option value="">Select a contractor</option>
              <option value={ALL}>All contractors</option>
              {contractors.map(worker => <option key={worker.id} value={worker.id}>{worker.firstName} {worker.lastName}</option>)}
            </select>
          </label>
          <Button type="button" variant="outline" onClick={prepare} disabled={!companyId || !contractorId || busy} data-testid="button-prepare-nec">
            {busy ? "Working…" : "Load preview"}
          </Button>
          {prepared.length > 0 && <ul className="space-y-1 text-sm" data-testid="list-nec-preview">
            {prepared.map((row, index) => <li key={index}>
              {row.name} · ${row.compensation} confirmed. Payroll ${row.payroll}, invoices ${row.invoices}.
              {!annual && ` Unverified payroll: $${row.unverified}.`}
            </li>)}
          </ul>}
          {issues.length > 0 && <ul className="space-y-1 text-sm text-destructive" role="alert">
            {issues.map((issue, index) => <li key={index}>{issue}</li>)}
          </ul>}
          {annual && exportable.length > 0 && <label className="block text-sm">
            <input type="checkbox" checked={reviewed} onChange={event => setReviewed(event.target.checked)} />
            {" "}I verified the tax profiles and reconciled these amounts.
            {issues.length > 0 && " The download excludes the contractors flagged above."}
            {exportable.length > 1 && " The combined PDF contains multiple recipients and is for administrator use only."}
          </label>}
          {annual && exportable.length > 0 && <label className="block text-sm">
            <input type="checkbox" checked={postToPortal} onChange={event => setPostToPortal(event.target.checked)} data-testid="checkbox-nec-post-to-portal" />
            {" "}Also post each contractor's form to their login (their copy shows only the last four digits of their TIN).
          </label>}
          {posted.length > 0 && <p className="text-sm" role="status" data-testid="text-nec-posted">
            Posted to the contractor's login: {posted.join(", ")}.
          </p>}
          <Button type="submit" disabled={busy || !exportable.length || (annual && !reviewed)}
            data-testid="button-fill-nec-copy-b">
            {annual ? "Download Copy B PDF" : "Export quarterly CSV"}
          </Button>
        </form>
      </details>
      <details className="rounded border p-3">
        <summary className="cursor-pointer font-medium">Download Copy B from a completed W-2</summary>
        <label className="mt-3 block text-sm">Completed W-2 PDF
          <input className="block" type="file" accept="application/pdf,.pdf" data-testid="input-recipient-tax-pdf"
            onChange={event => { setFile(event.target.files?.[0] ?? null); setW2Error(""); }} />
        </label>
        <Button type="button" onClick={downloadW2} disabled={!file || busy} data-testid="button-download-tax-copy-b">Download W-2 Copy B</Button>
        {w2Error && <p className="text-sm text-destructive" role="alert">{w2Error}</p>}
      </details>
    </section>
  );
}
