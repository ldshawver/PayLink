/**
 * Form 1099-NEC Copy B filler: the copy posted to a contractor's login shows
 * only the last four digits of the recipient TIN; the administrator's copy is
 * unchanged. Uses the bundled IRS template and synthetic values only. No DB,
 * no network.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fill2026NecCopyB } from "../client/src/lib/fill-1099-nec";

let passed = 0, failed = 0;
const check = (name: string, ok: boolean) => { if (ok) { passed++; console.log(`  ✓ ${name}`); } else { failed++; console.error(`  ✗ ${name}`); } };

/** All text of a PDF's streams, inflated where compressed. */
function streamText(pdf: Uint8Array): string {
  const buf = Buffer.from(pdf); const out: string[] = [buf.toString("latin1")];
  let i = 0;
  while ((i = buf.indexOf("stream", i)) >= 0) {
    let s = i + 6; if (buf[s] === 0x0d) s++; if (buf[s] === 0x0a) s++;
    const e = buf.indexOf("endstream", s); if (e < 0) break;
    try { out.push(zlib.inflateSync(buf.subarray(s, e)).toString("latin1")); } catch { /* not flate */ }
    i = e + 9;
  }
  // pdf-lib writes field appearances as hex strings: <3930302D...> Tj
  const all = out.join("\n");
  const hex = [...all.matchAll(/<([0-9A-Fa-f\s]{2,})>\s*Tj/g)].map((m) => Buffer.from(m[1].replace(/\s+/g, ""), "hex").toString("latin1"));
  return all + "\n" + hex.join("\n");
}

async function main() {
  const tpl = fs.readFileSync(path.join(process.cwd(), "client/src/assets/irs-1099-nec-2026.pdf"));
  const bytes = tpl.buffer.slice(tpl.byteOffset, tpl.byteOffset + tpl.byteLength) as ArrayBuffer;
  const input = new FormData();
  input.set("reviewed", "on");
  const values: Record<number, string> = {
    0: "ZZ Payer LLC", 1: "1 Main St", 3: "Springfield", 4: "5555550100", 5: "IL", 7: "62701", 8: "98-7654321",
    9: "900-71-2468", 10: "ZZ Recipient", 11: "2 Oak Ave", 13: "Springfield", 14: "IL", 16: "62702", 18: "2500.00",
  };
  for (const [k, v] of Object.entries(values)) input.set(`field-${k}`, v);

  const full = streamText(await fill2026NecCopyB(bytes, input));
  const truncated = streamText(await fill2026NecCopyB(bytes, input, { truncateRecipientTin: true }));
  check("admin copy carries the full recipient TIN", full.includes("900-71-2468"));
  check("portal copy does not carry the full recipient TIN", !truncated.includes("900-71-2468") && !truncated.includes("900712468"));
  check("portal copy shows the last four digits", truncated.includes("***-**-2468"));
  check("portal copy keeps the payer TIN", truncated.includes("98-7654321"));
  check("portal copy keeps the amount", truncated.includes("2500.00"));
  const bad = new FormData(); for (const [k, v] of input.entries()) bad.set(k, v as string); bad.set("field-9", "12345");
  const rejected = await fill2026NecCopyB(bytes, bad, { truncateRecipientTin: true }).then(() => false, () => true);
  check("an invalid recipient TIN is still rejected when truncating", rejected);
  console.log(`\nfill 1099-NEC truncate: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
