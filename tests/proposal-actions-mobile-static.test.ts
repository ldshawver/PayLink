/**
 * Proposal actions on a phone (CP-1C6B-0012). A contractor on mobile could not
 * submit an awarded-job draft: the proposal editor header kept the title and
 * every action (Save Draft, Submit for Review, Create Revision, Close) on one
 * non-wrapping row, so Submit was pushed past the right edge of a ~390px
 * screen; the detail view's action row scrolled sideways with its scrollbar
 * hidden. Desktop was fine. Both rows must wrap.
 *
 * Run: npx tsx tests/proposal-actions-mobile-static.test.ts
 */
import fs from "node:fs";

let passed = 0, failed = 0;
const check = (name: string, ok: boolean) => { if (ok) { passed++; console.log(`  ✓  ${name}`); } else { failed++; console.error(`  ✗  ${name}`); } };
const src = fs.readFileSync("client/src/pages/contractor-hub.tsx", "utf8");

const h = src.indexOf('data-testid="sheet-proposal-editor"');
const header = h < 0 ? "" : src.slice(h, src.indexOf("</SheetHeader>", h));
check("editor header found", header.length > 0 && header.includes('data-testid="btn-submit-proposal"'));
check("editor header row wraps", /className="flex flex-wrap items-center justify-between/.test(header));
check("editor action group wraps and never shrinks off-screen", /className="flex flex-wrap items-center justify-end gap-2 max-w-full"/.test(header)
  && !/<div className="flex items-center gap-2 shrink-0">/.test(header));

const d = src.indexOf('data-testid="proposal-detail-actions"');
const row = d < 0 ? "" : src.slice(src.lastIndexOf("<div", d), d);
check("detail action row wraps (no hidden horizontal scroll)", /flex flex-wrap/.test(row) && !/overflow-x-auto|scrollbar-none/.test(row));
const detail = d < 0 ? "" : src.slice(d, d + 4000);
check("contractor Submit button lives in the wrapping detail row", detail.includes('data-testid="btn-submit-from-detail"'));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
