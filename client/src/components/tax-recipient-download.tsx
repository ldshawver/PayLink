import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/queryClient";
import { fill2026NecCopyB } from "@/lib/fill-1099-nec";
import type { RecipientTaxForm } from "@/lib/tax-recipient-copy";

export function TaxRecipientDownload({ companyId, contractors }: {
  companyId: string;
  contractors: { id: string; firstName: string; lastName: string }[];
}) {
  const [kind, setKind] = useState<RecipientTaxForm>("1099-NEC");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [necError, setNecError] = useState("");
  const [fillingNec, setFillingNec] = useState(false);
  const [contractorId, setContractorId] = useState("");
  const [prepared, setPrepared] = useState<{
    fields: Record<string, string | null>; payroll: string; invoices: string; pending: boolean;
  } | null>(null);

  async function prepareNec() {
    if (!companyId || !contractorId || fillingNec) return;
    setFillingNec(true);
    setNecError("");
    setPrepared(null);
    try {
      const result = await apiRequest("POST", "/api/tax-wizard/1099-nec/prepare", { companyId, workerId: contractorId, year: 2026 });
      setPrepared(await result.json());
    } catch (failure) {
      setNecError(failure instanceof Error ? failure.message : "Unable to load verified payment records.");
    } finally {
      setFillingNec(false);
    }
  }

  async function fillNec(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (fillingNec || !prepared || prepared.pending) return;
    setNecError("");
    const input = new FormData(event.currentTarget);
    const template = input.get("template");
    if (!(template instanceof File) || !template.size || template.size > 10 * 1024 * 1024) {
      setNecError("Choose the original IRS PDF under 10 MB.");
      return;
    }
    setFillingNec(true);
    try {
      for (const [index, value] of Object.entries(prepared.fields)) {
        if (value) input.set(`field-${index}`, value);
      }
      const pdf = await fill2026NecCopyB(await template.arrayBuffer(), input);
      const url = URL.createObjectURL(new Blob([new Uint8Array(pdf)], { type: "application/pdf" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "2026-1099-NEC-Copy-B.pdf";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (failure) {
      setNecError(failure instanceof Error ? failure.message : "Unable to prepare the recipient copy.");
    } finally {
      setFillingNec(false);
    }
  }

  async function download() {
    if (!file || busy) return;
    setError("");
    setBusy(true);
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error("Choose a PDF under 10 MB.");
      const { extractTaxCopyB } = await import("@/lib/tax-recipient-copy");
      const bytes = await extractTaxCopyB(await file.arrayBuffer(), kind);
      const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "application/pdf" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `${kind}-recipient-copy-b.pdf`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (failure) {
      setError(failure instanceof Error && /^(Upload|Copy B|Use only|Could not identify|Choose)/.test(failure.message)
        ? failure.message : "Could not read the IRS PDF. Choose an editable original with Copy B completed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-3 rounded-lg border p-4" aria-labelledby="recipient-tax-download-title">
      <h3 id="recipient-tax-download-title" className="font-medium">Download a reviewed recipient copy</h3>
      <details className="rounded border p-3">
        <summary className="cursor-pointer font-medium">Fill a 2026 Form 1099-NEC</summary>
        <form className="mt-3 space-y-3" autoComplete="off" onSubmit={fillNec}>
          <p className="text-sm text-muted-foreground">
            Select the payer in the Tax Wizard and choose a contractor. MyPayLink loads the saved tax profile and confirmed 2026 payments.
          </p>
          <a className="text-sm underline" href="https://www.irs.gov/pub/irs-pdf/f1099nec.pdf" target="_blank" rel="noreferrer">
            Open IRS Form 1099-NEC template
          </a>
          <label className="block text-sm">Original IRS PDF
            <input className="block" name="template" type="file" accept="application/pdf,.pdf" required data-testid="input-nec-template" />
          </label>
          <label className="grid gap-1 text-sm">Contractor
            <select value={contractorId} disabled={fillingNec} data-testid="select-nec-contractor"
              onChange={event => { setContractorId(event.target.value); setPrepared(null); setNecError(""); }}>
              <option value="">Select a contractor</option>
              {contractors.map(worker => <option key={worker.id} value={worker.id}>{worker.firstName} {worker.lastName}</option>)}
            </select>
          </label>
          <Button type="button" variant="outline" onClick={prepareNec} disabled={!companyId || !contractorId || fillingNec} data-testid="button-prepare-nec">
            Load 2026 form data
          </Button>
          {prepared && <div className="space-y-1 text-sm" key={contractorId}>
            <p>{prepared.fields[0]} · {prepared.fields[10]}</p>
            <p>Recipient address: {[11, 12, 13, 14, 16].map(index => prepared.fields[index]).filter(Boolean).join(", ")}</p>
            <p>Recipient TIN ending in {prepared.fields[9]?.slice(-4)}</p>
            <p>Confirmed payroll: ${prepared.payroll} · Reportable invoice payments: ${prepared.invoices}</p>
            <p>Box 1a: ${prepared.fields[18]}</p>
            {prepared.pending && <p role="alert">Review unverified payroll before downloading a recipient form.</p>}
            <label className="block"><input name="reviewed" type="checkbox" required /> I verified the saved tax details against the W-9 and reconciled these amounts.</label>
          </div>}
          <Button type="submit" disabled={fillingNec || !prepared || prepared.pending} data-testid="button-fill-nec-copy-b">
            {fillingNec ? "Preparing…" : "Fill and download 2026 Copy B"}
          </Button>
          {necError && <p className="text-sm text-destructive" role="alert">{necError}</p>}
        </form>
      </details>
      <p className="text-sm text-muted-foreground">
        Fill in and verify Copy B on the official editable IRS PDF first. Your document stays in this browser.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-sm">Form
          <select className="rounded border bg-background p-2" data-testid="select-recipient-tax-form" value={kind}
            onChange={(event) => { setKind(event.target.value === "W-2" ? "W-2" : "1099-NEC"); setError(""); }}>
            <option value="1099-NEC">1099-NEC</option>
            <option value="W-2">W-2</option>
          </select>
        </label>
        <label className="grid gap-1 text-sm">Completed IRS PDF
          <input type="file" accept="application/pdf,.pdf" data-testid="input-recipient-tax-pdf"
            onChange={(event) => { setFile(event.target.files?.[0] ?? null); setError(""); }} />
        </label>
        <Button type="button" onClick={download} disabled={!file || busy} data-testid="button-download-tax-copy-b">
          {busy ? "Preparing…" : "Download Copy B"}
        </Button>
      </div>
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
    </section>
  );
}
