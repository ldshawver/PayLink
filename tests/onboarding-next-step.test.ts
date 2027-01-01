/** Who acts next on a contractor's onboarding (pure), and the return from Documenso. */
import fs from "node:fs";
import { onboardingNext } from "../client/src/lib/onboarding-next";
let failed = 0; const check = (n: string, ok: boolean, d?: unknown) => { console.log(`  ${ok ? "✓" : "✗"}  ${n}${ok ? "" : ` — ${JSON.stringify(d)}`}`); if (!ok) failed++; };
const KEYS = ["account_setup", "contractor_agreement", "government_id", "emergency_contact", "w9", "admin_review"];
const row = (status: string, done: string[] = []) => ({ status, steps: KEYS.map((key) => ({ key, status: done.includes(key) ? "completed" : "not_started" })) });
const sent = { contractor_agreement: { state: "awaiting_contractor_signature" }, w9: { state: "awaiting_contractor_signature" } };
let n = onboardingNext(row("invite_failed"), sent); check("failed invitation → administrator sends it again", n.who === "Administrator" && /again/.test(n.action), n);
n = onboardingNext(row("invited"), { ...sent, w9: { state: "failed" } }); check("failed W-9 → administrator sends it again", n.who === "Administrator" && n.action === "Send again: W-9.", n);
n = onboardingNext(row("invited"), { ...sent, contractor_agreement: { state: "awaiting_company_signature" } }); check("company signs first → company signer", n.who === "Company signer", n);
n = onboardingNext(row("invited"), sent); check("everything sent → contractor, with the whole list", n.who === "Contractor" && /set up their account, sign the agreement, sign the W-9, upload their ID, add an emergency contact/.test(n.action), n);
n = onboardingNext(row("in_progress", KEYS.slice(0, 5)), {}); check("all done → administrator approves", n.who === "Administrator" && /approve/.test(n.action), n);
n = onboardingNext(row("in_progress", ["account_setup", "government_id", "emergency_contact", "w9"]), { contractor_agreement: { state: "verifying" } }); check("signed, verifying → nobody has to act", n.who === "No one", n);
n = onboardingNext(row("verified")); check("verified → complete", n.who === "No one" && /complete/.test(n.action), n);
const read = (f: string) => fs.readFileSync(f, "utf8");
check("onboarding documents return the signer to MyPayLink", /override: \{ redirectUrl: req\.returnUrl \}/.test(read("server/services/documenso.ts")) && /\/sign\/onboarding-complete/.test(read("server/contractor-onboarding/esign.ts")));
check("…to a public page that cannot render blank", /startsWith\("\/sign\/onboarding-complete"\)[\s\S]{0,400}AppErrorBoundary[\s\S]{0,200}OnboardingSignedPage/.test(read("client/src/App.tsx")));
if (failed) process.exit(1); console.log("onboarding next step: all passed");
