/**
 * Static guards for the onboarding document-delivery repair (see
 * onboarding-esign-delivery-db.test.ts for the behaviour). Pins the rules that
 * a later edit could quietly undo.
 */
import fs from "node:fs";

let passed = 0, failed = 0;
function check(name: string, ok: boolean) {
  if (ok) { passed++; console.log(`  ✓  ${name}`); } else { failed++; console.error(`  ✗  ${name}`); }
}
const read = (p: string) => fs.readFileSync(p, "utf8");
const svc = read("server/contractor-onboarding/esign.ts");
const full = read("server/contractor-onboarding/full.ts");
const complete = read("server/contractor-onboarding/esign-complete.ts");
const documenso = read("server/services/documenso.ts");
const routes = read("server/routes.ts");
const page = read("client/src/pages/contractor-onboarding.tsx");
const hub = read("client/src/pages/contractor-hub.tsx");

check("template send stores the ENVELOPE id first (every later lookup is /envelope/{id})", /String\(doc\?\.envelopeId \?\? doc\?\.id/.test(documenso));
check("Documenso calls time out (a hung call becomes an uncertain send, not a stuck one)", /signal: AbortSignal\.timeout\(DOCUMENSO_TIMEOUT_MS\)/.test(documenso));
check("every onboarding send carries our externalId", /externalId: externalIdForRequest\(requestId\)/.test(svc));
check("no answer / 5xx → 'uncertain' (kept live), 4xx → 'error'", /isUncertainProviderError\(e\)[\s\S]{0,300}status = 'uncertain'/.test(svc) && /return status >= 500 \|\| status === 408;/.test(svc));
check("a stale 'creating' send is never failed blindly: it becomes uncertain and is reconciled", !/status = 'error', updated_at = NOW\(\) WHERE id = \$\{active\.id\}/.test(svc) && /SET status = 'uncertain', updated_at = NOW\(\) WHERE id = \$\{active\.id\} AND status = 'creating'/.test(svc));
check("an uncertain send is reconciled with Documenso before any new send", /if \(pending\) await reconcileUncertainSend\(/.test(svc) && svc.indexOf("if (pending) await reconcileUncertainSend(") < svc.indexOf("const claim = await db.transaction("));
check("the document row is written with the request (before Documenso is called)", (() => {
  const a = svc.indexOf("INSERT INTO worker_onboarding_documents"), b = svc.indexOf("result = await client.create(");
  return a > 0 && b > a;
})());
check("full onboarding checks readiness BEFORE creating the contractor", full.indexOf("checkDeliveryReadiness(") > 0 && full.indexOf("checkDeliveryReadiness(") < full.indexOf("createContractorForOnboarding({"));
check("readiness checks each template live in Documenso", /checkDeliveryReadiness\(\{ companyId: input\.companyId, representativeUserId: user\.id, live: true/.test(full));
check("turning a template on verifies it in Documenso first", /if \(input\.enabled\) \{[\s\S]{0,200}checkMappingInDocumenso\(/.test(svc));
check("main Documenso webhook hands onboarding events over BEFORE storing anything",
  (() => { const i = routes.indexOf('app.post("/api/webhooks/documenso",'); const f = routes.indexOf("onboardingRequestForEvent(payload)", i); const w = routes.indexOf("INSERT INTO webhook_events", i); return i > 0 && f > i && w > f; })());
check("onboarding sweep runs in the periodic Documenso reconcile", /sweepOnboardingSignatures\(\)/.test(routes));
check("completion records signing progress (roles only) while not complete", /recordProgress\(step\.id, claim\.id, doc,/.test(complete));
check("logs in the send path carry kind + status only", (svc.match(/console\.warn\(`[^`]*`\)/g) || []).every((l) => (l.match(/\$\{([^}]*)\}/g) || []).every((v) => /^\$\{(args\.kind|kind|e\?\.status \?\? "n\/a")\}$/.test(v))));
check("onboarding page: document status shown for every onboarding (not only after account setup)",
  !/s\.key === "account_setup" && s\.status === "completed"\) && \(\s*<div className="flex flex-col gap-1\.5">/.test(page) && /data-testid=\{`esign-status-\$\{kind\}-\$\{r\.onboardingId\}`\}/.test(page));
check("onboarding page: Send again / Check status only when the server allows", /st\?\.canSend/.test(page) && /st\?\.canCheck/.test(page));
check("onboarding page: every delivery state has a label", ["not_sent", "pending_creation", "distributed", "awaiting_company_signature", "awaiting_contractor_signature", "verifying", "completed", "failed"].every((k) => new RegExp(`${k}: "`).test(page)));
check("hub: 'in progress' is not counted as sent", /d\.outcome === "sent" \|\| d\.outcome === "already_sent"/.test(hub) && !/d && d\.outcome !== "not_sent"/.test(hub));
check("hub: a partial result stays on screen (not just a toast)", /data-testid="panel-full-result"/.test(hub) && /setFullResult\(\{ companyId: r\.companyId/.test(hub));
check("hub: onboarding list can be scoped to a company (platform administrators have none of their own)", /\/api\/worker-onboarding\$\{qs\}/.test(hub) && /select-onboarding-list-company/.test(hub));

console.log(`\nonboarding e-sign delivery static: ${passed} passed${failed ? `, ${failed} failed` : ""}`);
process.exit(failed ? 1 : 0);
