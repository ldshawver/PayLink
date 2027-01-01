/**
 * Company implementation readiness: what a company still needs before its
 * contractors can be onboarded automatically, each with the action that fixes
 * it. Works for any company; nothing here is company-specific, and nothing is
 * changed by reading it. No tokens, keys, template contents or tax data.
 */
import { sql } from "drizzle-orm";
import { db } from "../db";
import { getDocumensoBaseUrlInfo, validateDocumensoConfig } from "../services/documenso";
import { companyOwners, pendingOwnerInvite } from "../company-ownership";
import { checkDeliveryReadiness, esignServerStatus, type DocReadiness } from "./esign";
import { ONBOARDING_ADMIN_ROLES, ONBOARDING_GRANT_ROLES, roleList } from "./roles";
import { activeSigners } from "./signing-authority";

const rowsOf = <T>(r: any): T[] => (Array.isArray(r) ? r : r?.rows ?? []);

export type ReadinessKey = "owner" | "administrator" | "signer" | "agreement_template" | "w9_template" | "esign_integration" | "invitation_delivery" | "contractor_onboarding";
export interface ReadinessItem { key: ReadinessKey; label: string; ready: boolean; detail: string; action: string | null }
export interface CompanyReadiness { ready: boolean; items: ReadinessItem[] }

export async function companyReadiness(args: { companyId: string; viewerUserId: string; baseUrl: string | null }): Promise<CompanyReadiness> {
  const { companyId } = args;
  const items: ReadinessItem[] = [];
  const add = (key: ReadinessKey, label: string, ready: boolean, detail: string, action: string | null) =>
    items.push({ key, label, ready, detail, action: ready ? null : action });

  const owners = await companyOwners(db, companyId);
  const pending = owners.length ? null : await pendingOwnerInvite(companyId);
  add("owner", "Company owner", owners.length > 0,
    owners.length ? owners.map((o) => o.name).join(", ") : pending ? `Ownership link sent ${pending.sentAt.slice(0, 10)}, not confirmed yet.` : "No one owns this company yet.",
    pending ? "The person who received the email must open the link and confirm with their password. You can send a new link." : "Send an ownership link to the company's owner. They confirm it with their own password.");

  const admins = rowsOf<any>(await db.execute(sql`
    SELECT u.username, u.email, u.email_verified_at FROM users u
     WHERE COALESCE(u.is_active, true) AND u.role NOT LIKE 'platform\\_%'
       AND ((u.company_id = ${companyId} AND u.role IN (${roleList(ONBOARDING_ADMIN_ROLES)}))
            OR EXISTS (SELECT 1 FROM company_user_access a WHERE a.user_id = u.id AND a.company_id = ${companyId}
                         AND a.is_active AND a.role IN (${roleList(ONBOARDING_GRANT_ROLES)})))`));
  const verified = admins.filter((a) => a.email && a.email_verified_at);
  add("administrator", "Administrator account", verified.length > 0,
    verified.length ? verified.map((a) => a.email).join(", ") : admins.length ? "The administrator's account has no verified email address." : "No administrator account has access to this company.",
    "Send the ownership link to the administrator. Confirming it adds and verifies their email address.");

  const signers = await activeSigners(db, companyId);
  add("signer", "Authorized signer", signers.length > 0, signers.length ? signers.map((s) => s.name).join(", ") : "No one can sign for this company.",
    owners.length ? "The company owner must give someone signing authority under “Who can sign for the company”." : "Set a company owner first. The owner then decides who may sign.");

  const server = await esignServerStatus();
  const serverReady = server.tablesReady && server.documensoConfigured && server.sendingEnabled;
  const docs = await checkDeliveryReadiness({ companyId, representativeUserId: args.viewerUserId, live: true });
  const template = (key: ReadinessKey, label: string, d: DocReadiness, otherwise: string) => {
    // The signer is its own item, so a template waiting only for one is itself ready.
    const ready = d.ready || d.code === "countersigner_not_configured";
    add(key, label, ready, ready ? "Approved and turned on." : serverReady ? d.message ?? "Not set up." : "Cannot be checked until the e-signature integration is ready.", otherwise);
  };
  template("agreement_template", "Agreement template", docs.documents.contractor_agreement, "Under “Documents to sign”, enter the Documenso template for this company's agreement and turn it on.");
  template("w9_template", "W-9 template", docs.documents.w9, "Under “Documents to sign”, enter the Documenso W-9 template and turn it on.");

  const webhook = !!validateDocumensoConfig().webhookSecretConfigured;
  const missing = [
    !server.tablesReady && "the onboarding signature tables",
    !server.documensoConfigured && "the Documenso address and API key",
    !webhook && "the Documenso webhook secret",
    !server.sendingEnabled && "the onboarding e-signature switch",
  ].filter(Boolean) as string[];
  add("esign_integration", "E-signature integration", missing.length === 0,
    missing.length ? `Not set on this server: ${missing.join(", ")}.` : `Connected to ${getDocumensoBaseUrlInfo().publicBaseUrl}.`,
    "A server administrator must set these. In Documenso, the webhook must use the same secret.");

  const { getTransporter } = await import("../notifications");
  const mail = !!(await getTransporter().catch(() => null));
  add("invitation_delivery", "Account invitation delivery", mail && !!args.baseUrl,
    mail && args.baseUrl ? "Email is configured." : !mail ? "No email server is configured." : "The server's public address (APP_BASE_URL) is not set.",
    !mail ? "Set up the email server in Settings." : "A server administrator must set APP_BASE_URL.");

  const open = items.filter((i) => !i.ready);
  add("contractor_onboarding", "Contractor onboarding", open.length === 0,
    open.length === 0 ? "New contractors get the invitation, W-9 and agreement automatically." : `Waiting for: ${open.map((i) => i.label.toLowerCase()).join(", ")}.`,
    "Complete the items above. Contractors added before then are kept, and anything not sent can be retried.");
  return { ready: open.length === 0, items };
}
