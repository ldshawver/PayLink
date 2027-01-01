/** Pure rules for employee login status (shared/worker-account-status.ts) plus the client wiring that must not hide a failure. */
import fs from "node:fs";
import { ACCOUNT_STATUS_META, canSendInvite, deriveWorkerAccountStatus as derive, displayedAccountStatus as shown } from "../shared/worker-account-status";
let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { if (c) { pass++; console.log(`  ✓  ${n}`); } else { fail++; console.error(`  ✗  ${n}`); } };
const now = new Date("2026-12-20T12:00:00Z");
const f = { workerCompanyId: "A", logins: [] as { companyId: string | null; isActive: boolean }[], linkNeedsReview: false, hasPendingInvite: false, pendingInviteExpiresAt: null as Date | null };
const st = (o: Partial<typeof f>) => derive({ ...f, ...o }, now).status;

ok("nothing → not_provisioned", st({}) === "not_provisioned");
ok("live invite → invitation_pending", st({ hasPendingInvite: true, pendingInviteExpiresAt: new Date("2026-12-27") }) === "invitation_pending");
ok("past expiry → invitation_expired", st({ hasPendingInvite: true, pendingInviteExpiresAt: new Date("2026-12-01") }) === "invitation_expired");
ok("one active login → active, even with a stale invite", st({ logins: [{ companyId: "A", isActive: true }], hasPendingInvite: true }) === "active");
ok("only disabled logins → suspended", st({ logins: [{ companyId: "A", isActive: false }] }) === "suspended");
ok("login in another company → configuration_error", st({ logins: [{ companyId: "B", isActive: true }] }) === "configuration_error");
ok("login without a company → configuration_error", st({ logins: [{ companyId: null, isActive: true }] }) === "configuration_error");
ok("two active logins → configuration_error", st({ logins: [{ companyId: "A", isActive: true }, { companyId: "A", isActive: true }] }) === "configuration_error");
ok("link awaiting review → configuration_error", st({ linkNeedsReview: true }) === "configuration_error");
ok("every configuration_error carries a reason", !!derive({ ...f, linkNeedsReview: true }, now).issue);

ok("failed request → unavailable, never not_provisioned", shown({ isLoading: false, isError: true }, "w") === "unavailable");
ok("employee missing from the answer → unavailable", shown({ isLoading: false, isError: false, data: {} }, "w") === "unavailable");
ok("unknown status text → unavailable", shown({ isLoading: false, isError: false, data: { w: { status: "no_login" } } }, "w") === "unavailable");
ok("loading → loading", shown({ isLoading: true, isError: false }, "w") === "loading");
ok("no invite button while the status is unknown or broken", !canSendInvite("unavailable") && !canSendInvite("loading") && !canSendInvite("configuration_error") && !canSendInvite("active"));
ok("requested labels", ["Not provisioned", "Invitation pending", "Invitation expired", "Active", "Suspended", "Configuration error"].every((l) => Object.values(ACCOUNT_STATUS_META).some((m) => m.label === l)));

const page = fs.readFileSync("client/src/pages/employee.tsx", "utf8"), dialog = fs.readFileSync("client/src/pages/employees.tsx", "utf8");
ok("status request failures are thrown, not turned into {}", /Account statuses failed to load/.test(page) && !/if \(!res\.ok\) return \{\};/.test(page));
ok("Account Access lists employees, not only logins", /data-testid=\{`row-account-\$\{w\.id\}`\}/.test(page) && /allWorkers\.map\(w =>/.test(page));
ok("inactive (onboarding) employees can be chosen when linking a login", !/allWorkers\?\.filter\(w => w\.isActive\)/.test(page));
ok("'No login account exists' needs a successful answer", dialog.indexOf("!usersLoaded ?") > 0 && dialog.indexOf("!usersLoaded ?") < dialog.indexOf("No login account exists"));
console.log(`\n${pass} passed, ${fail} failed`); if (fail) process.exit(1);
