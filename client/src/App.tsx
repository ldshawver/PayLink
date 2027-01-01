import { Component, lazy, Suspense, useEffect, useState, useCallback } from "react";
import { Link, Switch, Route, useLocation } from "wouter";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/app-sidebar";
import { PlatformSidebar } from "@/components/platform-sidebar";
import { ThemeProvider } from "@/components/theme-provider";
import { ThemeToggle } from "@/components/theme-toggle";
import { ClockInButton } from "@/components/clock-in-button";
import { AuthProvider, useAuth } from "@/hooks/use-auth";
import { Loader2, Menu } from "lucide-react";
import { useIsMobile } from "@/hooks/use-mobile";
import { useSidebar } from "@/components/ui/sidebar";
import { useTrial } from "@/hooks/use-trial";
import { TrialBanner } from "@/components/trial-banner";
import { LicenseStatusBanner } from "@/components/license-status-banner";
import { UpgradeModal } from "@/components/upgrade-modal";
import { FeedbackButton } from "@/components/FeedbackButton";
import { ApiHealthBanner } from "@/components/api-health-banner";
import { usePushNotifications } from "@/hooks/use-push-notifications";
import { useBiometricAuth } from "@/hooks/use-biometric-auth";
import { useKeyboardManager, usePageTransition, useAppLifecycle } from "@/hooks/use-native-platform";
import { canAccessPlatformConsole } from "@/lib/roles";
import { AccountBlocked } from "@/components/account-blocked";
import { FeatureGate } from "@/components/feature-gate";

// ─── Lazy page imports (code-split by route) ──────────────────────────────────
const NotFound = lazy(() => import("@/pages/not-found"));
const OnboardingWizard = lazy(() => import("@/pages/onboarding"));
const Dashboard = lazy(() => import("@/pages/dashboard"));
const AttendancePage = lazy(() => import("@/pages/attendance"));
const SchedulePage = lazy(() => import("@/pages/schedule"));
const EmployeePage = lazy(() => import("@/pages/employee"));
const CompanyPage = lazy(() => import("@/pages/company"));
const PayrollPage = lazy(() => import("@/pages/payroll"));
const PolicyPage = lazy(() => import("@/pages/policy"));
const HRPage = lazy(() => import("@/pages/hr"));
const ReportsPage = lazy(() => import("@/pages/reports"));
const ExpensesPage = lazy(() => import("@/pages/expenses"));
const TimeClock = lazy(() => import("@/pages/time-clock"));
const PrintCheckPage = lazy(() => import("@/pages/print-check"));
const PrintExpenseCheckPage = lazy(() => import("@/pages/print-expense-check"));
const MyProfilePage = lazy(() => import("@/pages/my-profile"));
const PayrollAuditPage = lazy(() => import("@/pages/payroll-audit"));
const CustomersPage = lazy(() => import("@/pages/customers"));
const InvoicesPage = lazy(() => import("@/pages/invoices"));
const PayInvoicePage = lazy(() => import("@/pages/pay-invoice"));
const BillingPage = lazy(() => import("@/pages/billing"));
const CompanyDocumentsPage = lazy(() => import("@/pages/company-documents"));
const OnboardingProjectsPage = lazy(() => import("@/pages/onboarding-projects"));
const OnboardingTemplatesPage = lazy(() => import("@/pages/onboarding-templates"));
const EngagementFeedPage = lazy(() => import("@/pages/engagement-feed"));
const LicenseRequestsPage = lazy(() => import("@/pages/license-requests"));
const PortalOnboardingPage = lazy(() => import("@/pages/portal-onboarding"));
const LoginPage = lazy(() => import("@/pages/login"));
const AcceptInvitePage = lazy(() => import("@/pages/accept-invite"));
const ContractorPasswordSetupPage = lazy(() => import("@/pages/contractor-password-setup"));
const VerifyEmailPage = lazy(() => import("@/pages/verify-email"));
const ResetPasswordPage = lazy(() => import("@/pages/reset-password"));
const ContractorSignupPage = lazy(() => import("@/pages/contractor-signup"));
const JobBoardPublicRoute = lazy(() => import("@/pages/job-board-public"));
const ApplicantPortalPage = lazy(() => import("@/pages/applicant-portal"));
const ContractorAccessRequestsPage = lazy(() => import("@/pages/contractor-access-requests"));
const ContractorOnboardingPage = lazy(() => import("@/pages/contractor-onboarding"));
const MyOnboardingPage = lazy(() => import("@/pages/my-onboarding"));
const OnboardingSignedPage = lazy(() => import("@/pages/onboarding-signed"));
const VendorManagementPage = lazy(() => import("@/pages/vendor-management"));
const VendorPortalPage = lazy(() => import("@/pages/vendor-portal"));
const NotificationSettingsPage = lazy(() => import("@/pages/notification-settings"));
const NotificationTemplatesPage = lazy(() => import("@/pages/notification-templates"));
const MessagesPage = lazy(() => import("@/pages/messages"));
const TradeCompensationPage = lazy(() => import("@/pages/trade-compensation"));
const AgreementsPage = lazy(() => import("@/pages/agreements"));
const OnboardingAdminPage = lazy(() => import("@/pages/onboarding-admin"));
const OnboardingPortalPage = lazy(() => import("@/pages/onboarding-portal"));
const PermissionsPage = lazy(() => import("@/pages/permissions"));
const ProvisioningPage = lazy(() => import("@/pages/provisioning"));
const AuditLogPage = lazy(() => import("@/pages/audit-log"));
const BizDocsPage = lazy(() => import("@/pages/biz-docs"));
const ContractorHubPage = lazy(() => import("@/pages/contractor-hub"));
const ContractSigningPage = lazy(() => import("@/pages/contract-signing"));
const ContractorContractSigningPage = lazy(() => import("@/pages/contractor-contract-signing"));
const TreasuryPage = lazy(() => import("@/pages/treasury"));
const SettingsPage = lazy(() => import("@/pages/settings"));
const PlatformHomePage = lazy(() => import("@/pages/platform-home"));
const FeatureRegistryPage = lazy(() => import("@/pages/feature-registry"));
const RoleManagementPage = lazy(() => import("@/pages/role-management"));
const PlatformAuditPage = lazy(() => import("@/pages/platform-audit"));
const InventoryPage = lazy(() => import("@/pages/inventory"));
const KpiGoalsPage = lazy(() => import("@/pages/kpi-goals"));
const EmailSettingsPage = lazy(() => import("@/pages/email-settings"));
const SmsSettingsPage = lazy(() => import("@/pages/sms-settings"));
const GdprInventoryPage = lazy(() => import("@/pages/gdpr-inventory"));
const PrivacyAuditLogPage = lazy(() => import("@/pages/privacy-audit-log"));
const FeedbackAdminPage = lazy(() => import("@/pages/FeedbackAdminPage"));
const MyFeedbackPage = lazy(() => import("@/pages/MyFeedbackPage"));
const BreachResponsePage = lazy(() => import("@/pages/breach-response"));
const MfaSettingsPage = lazy(() => import("@/pages/mfa-settings"));
const ProposalPortalPage = lazy(() => import("@/pages/proposal-portal"));
const AppDoctorPage = lazy(() => import("@/pages/app-doctor"));
const PlatformTenantsPage = lazy(() => import("@/pages/platform-tenants"));
const PlatformLicensesPage = lazy(() => import("@/pages/platform-licenses"));
const MarketingHomePage = lazy(() => import("@/pages/marketing-home"));
// ─── Shared page-loading fallback ────────────────────────────────────────────
function PageLoader() {
  return (
    <div className="flex items-center justify-center min-h-screen">
      <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
    </div>
  );
}

/** Returns true if the error is a Vite/webpack chunk-load failure after a deployment. */
function isChunkLoadError(error: Error): boolean {
  const msg = error.message || "";
  return (
    msg.includes("Failed to fetch dynamically imported module") ||
    msg.includes("Importing a module script failed") ||
    msg.includes("ChunkLoadError") ||
    msg.includes("Loading chunk") ||
    /failed to load.*\.js/i.test(msg)
  );
}

/** Reload guard — prevents infinite reload loops (10 s cooldown). */
function safeReload(): void {
  const RELOAD_KEY = "paylink_chunk_reload_at";
  const last = Number(sessionStorage.getItem(RELOAD_KEY) || "0");
  if (Date.now() - last > 10_000) {
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
    window.location.reload();
  }
}

class AppErrorBoundary extends Component<
  { children: React.ReactNode; area?: string },
  { error: Error | null; isChunkError: boolean }
> {
  state = { error: null as Error | null, isChunkError: false };

  static getDerivedStateFromError(error: Error) {
    return { error, isChunkError: isChunkLoadError(error) };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    // Chunk-load errors are expected after deployments — auto-reload silently.
    if (isChunkLoadError(error)) {
      safeReload();
      return;
    }

    // All other errors get reported to App Doctor.
    fetch("/api/app-doctor/reports", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source: "react_error_boundary",
        severity: "critical",
        title: error.message || "React render failure",
        message: error.message || "React render failure",
        stack: `${error.stack || ""}\n\nComponent stack:\n${info.componentStack || ""}`.trim(),
        route: window.location.pathname + window.location.search,
        context: { area: this.props.area || "app", url: window.location.href, userAgent: navigator.userAgent },
      }),
    }).catch(() => {});
  }

  render() {
    if (!this.state.error) return this.props.children;

    // Chunk-load errors: show a minimal "updating" message while reload fires.
    if (this.state.isChunkError) {
      return (
        <div className="flex min-h-[60vh] items-center justify-center p-6">
          <div className="max-w-sm rounded-lg border bg-background p-6 shadow-sm text-center">
            <h2 className="text-lg font-semibold">App Updated</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              A new version of PayLink is available. Reloading now…
            </p>
            <button
              className="mt-4 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
              onClick={safeReload}
            >
              Reload Now
            </button>
          </div>
        </div>
      );
    }

    return (
      <div className="flex min-h-[60vh] items-center justify-center p-6">
        <div className="max-w-xl rounded-lg border bg-background p-6 shadow-sm">
          <h2 className="text-lg font-semibold">Something went wrong</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            An unexpected error occurred. This has been reported and our team will investigate. You can reload the page to continue.
          </p>
          <pre className="mt-4 max-h-40 overflow-auto rounded bg-muted p-3 text-xs whitespace-pre-wrap">
            {this.state.error.message}
          </pre>
          <div className="mt-4 flex flex-wrap gap-2">
            <button className="rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground" onClick={() => window.location.reload()}>
              Reload
            </button>
          </div>
        </div>
      </div>
    );
  }
}

// Client-side role expansion — maps new explicit role names to legacy aliases for RoleGuard
const ADMIN_ROLE_ALIASES = new Set([
  "admin", "system_admin", "platform_super_admin", "platform_admin", "platform_support", "platform_implementation",
  "tenant_owner", "tenant_admin", "tenant_hr_admin", "tenant_payroll_admin", "tenant_finance_admin",
]);
const MANAGER_ROLE_ALIASES = new Set([
  ...Array.from(ADMIN_ROLE_ALIASES),
  "manager", "supervisor", "tenant_manager", "tenant_supervisor",
]);

function expandRoles(role: string): string[] {
  const out: string[] = [role];
  if (ADMIN_ROLE_ALIASES.has(role)) out.push("admin");
  if (MANAGER_ROLE_ALIASES.has(role)) out.push("manager");
  return out;
}

function AccessDenied() {
  return (
    <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4 text-center p-6">
      <div className="h-14 w-14 rounded-full bg-destructive/10 flex items-center justify-center">
        <span className="text-2xl text-destructive font-bold">403</span>
      </div>
      <h2 className="text-xl font-semibold">Access Denied</h2>
      <p className="text-muted-foreground max-w-sm text-sm">
        You don't have permission to view this page. Contact your administrator if you believe this is an error.
      </p>
    </div>
  );
}

function RoleGuard({ roles, children }: { roles: string[]; children: React.ReactNode }) {
  const { user } = useAuth();
  const userRole = user?.role || "employee";
  const expanded = expandRoles(userRole);
  const allowed = roles.some(r => expanded.includes(r));

  if (!allowed) return <AccessDenied />;
  return <>{children}</>;
}

function StrictRoleGuard({ roles, children }: { roles: string[]; children: React.ReactNode }) {
  const { user, isLoading } = useAuth();
  if (isLoading || !user) return null;
  if (!roles.includes(user.role)) return <AccessDenied />;
  return <>{children}</>;
}

// =============================================================================
// MYPAYLINK SCOPE LOCK
// This product is payroll / HR / workforce / finance infrastructure.
// Do NOT replace any route or dashboard with CRM, sales, marketing, or LUXit flows.
// Approved modules: Payroll, Time & Attendance, HR, Employees, Contractors,
//   Scheduling, Expenses, Documents, Reports, Compliance, Check Printing.
// Forbidden: deal-pipeline, leads, campaigns, sales dashboard, marketing views.
// See: docs/project-scope-guardrails.md
// =============================================================================
function AuthenticatedRouter() {
  return (
    <Suspense fallback={<PageLoader />}>
      <Switch>
        <Route path="/app" component={Dashboard} />
        <Route path="/app/dashboard" component={Dashboard} />
        <Route path="/app/onboarding" component={OnboardingWizard} />
        <Route path="/app/attendance" component={AttendancePage} />
        <Route path="/app/schedule" component={SchedulePage} />
        <Route path="/app/employee">{() => <RoleGuard roles={["admin", "manager"]}><EmployeePage /></RoleGuard>}</Route>
        <Route path="/app/company">{() => <RoleGuard roles={["admin", "manager"]}><CompanyPage /></RoleGuard>}</Route>
        <Route path="/app/company-documents">{() => <RoleGuard roles={["admin", "manager"]}><CompanyDocumentsPage /></RoleGuard>}</Route>
        <Route path="/app/payroll">{() => <RoleGuard roles={["admin", "manager"]}><PayrollPage /></RoleGuard>}</Route>
        <Route path="/app/policy">{() => <RoleGuard roles={["admin"]}><PolicyPage /></RoleGuard>}</Route>
        <Route path="/app/hr">{() => <RoleGuard roles={["admin", "manager"]}><HRPage /></RoleGuard>}</Route>
        <Route path="/app/reports">{() => <RoleGuard roles={["admin", "manager"]}><ReportsPage /></RoleGuard>}</Route>
        <Route path="/app/expenses" component={ExpensesPage} />
        <Route path="/app/payroll-audit">{() => <RoleGuard roles={["admin", "manager"]}><PayrollAuditPage /></RoleGuard>}</Route>
        <Route path="/app/customers">{() => <RoleGuard roles={["admin", "manager"]}><CustomersPage /></RoleGuard>}</Route>
        <Route path="/app/invoices">{() => <RoleGuard roles={["admin", "manager"]}><InvoicesPage /></RoleGuard>}</Route>
        {/* Platform-owner routes — redirect to /platform/* */}
        <Route path="/app/onboarding-projects">{() => <PlatformRedirect to="/platform/onboarding-projects" />}</Route>
        <Route path="/app/onboarding-templates">{() => <PlatformRedirect to="/platform/onboarding-templates" />}</Route>
        <Route path="/app/engagement-feed" component={EngagementFeedPage} />
        <Route path="/app/license-requests">{() => <PlatformRedirect to="/platform/license-requests" />}</Route>
        <Route path="/app/print-check/:runId">{() => <RoleGuard roles={["admin", "manager"]}><PrintCheckPage /></RoleGuard>}</Route>
        <Route path="/app/print-expense-check" component={PrintExpenseCheckPage} />
        <Route path="/app/my-profile" component={MyProfilePage} />
        <Route path="/app/notification-settings" component={NotificationSettingsPage} />
        <Route path="/app/notification-templates" component={NotificationTemplatesPage} />
        <Route path="/app/messages" component={MessagesPage} />
        <Route path="/app/trade-compensation">{() => <RoleGuard roles={["admin", "manager"]}><FeatureGate featureKey="tenant.finance.trade-compensation" featureName="Trade Compensation"><TradeCompensationPage /></FeatureGate></RoleGuard>}</Route>
        <Route path="/app/inventory" component={InventoryPage} />
        <Route path="/app/agreements">{() => <PlatformRedirect to="/platform/agreements" />}</Route>
        <Route path="/app/contractor-onboarding">{() => <PlatformRedirect to="/platform/contractor-onboarding" />}</Route>
        <Route path="/app/permissions">{() => <PlatformRedirect to="/platform/permissions" />}</Route>
        <Route path="/app/provisioning">{() => <PlatformRedirect to="/platform/provisioning" />}</Route>
        <Route path="/app/audit-log">{() => <PlatformRedirect to="/platform/audit-log" />}</Route>
        <Route path="/app/biz-docs" component={BizDocsPage} />
        <Route path="/app/contractor-hub/contracts/:id/sign">{() => <FeatureGate featureKey="tenant.finance.contractor-hub" featureName="Contractor Hub"><ContractorContractSigningPage /></FeatureGate>}</Route>
        <Route path="/app/my-onboarding">{() => <RoleGuard roles={["contractor", "employee"]}><MyOnboardingPage /></RoleGuard>}</Route>
        <Route path="/app/contractor-hub/onboarding">{() => <RoleGuard roles={["admin", "manager", "owner"]}><ContractorOnboardingPage /></RoleGuard>}</Route>
        <Route path="/app/contractor-hub">{() => <FeatureGate featureKey="tenant.finance.contractor-hub" featureName="Contractor Hub"><ContractorHubPage /></FeatureGate>}</Route>
        <Route path="/app/contractor-access-requests">{() => <RoleGuard roles={["admin", "manager"]}><ContractorAccessRequestsPage /></RoleGuard>}</Route>
        <Route path="/app/vendors">{() => <RoleGuard roles={["admin", "manager"]}><VendorManagementPage /></RoleGuard>}</Route>
        <Route path="/app/vendor-portal">{() => <RoleGuard roles={["vendor"]}><VendorPortalPage /></RoleGuard>}</Route>
        <Route path="/app/treasury">{() => <RoleGuard roles={["admin"]}><FeatureGate featureKey="tenant.finance.treasury" featureName="Stripe Treasury"><TreasuryPage /></FeatureGate></RoleGuard>}</Route>
        <Route path="/app/settings">{() => <RoleGuard roles={["admin"]}><SettingsPage /></RoleGuard>}</Route>
        <Route path="/app/settings/email">{() => <StrictRoleGuard roles={["admin", "system_admin", "platform_super_admin", "platform_admin", "tenant_owner"]}><EmailSettingsPage /></StrictRoleGuard>}</Route>
        <Route path="/app/settings/sms">{() => <StrictRoleGuard roles={["admin", "system_admin", "platform_super_admin", "platform_admin", "tenant_owner"]}><SmsSettingsPage /></StrictRoleGuard>}</Route>
        <Route path="/app/role-management">{() => <StrictRoleGuard roles={["admin", "system_admin", "platform_super_admin", "platform_admin", "tenant_owner", "tenant_admin"]}><RoleManagementPage /></StrictRoleGuard>}</Route>
        <Route path="/app/kpi-goals">{() => <RoleGuard roles={["admin", "manager"]}><KpiGoalsPage /></RoleGuard>}</Route>
        <Route path="/app/mfa-settings" component={MfaSettingsPage} />
        <Route path="/app/privacy-audit-log">{() => <StrictRoleGuard roles={["admin", "system_admin", "platform_super_admin", "platform_admin", "tenant_owner", "tenant_admin"]}><PrivacyAuditLogPage /></StrictRoleGuard>}</Route>
        <Route path="/app/app-doctor">{() => <RoleGuard roles={["admin", "manager"]}><AppDoctorPage /></RoleGuard>}</Route>
        <Route path="/app/feedback-admin">{() => <RoleGuard roles={["admin", "manager"]}><FeedbackAdminPage /></RoleGuard>}</Route>
        <Route path="/app/my-feedback" component={MyFeedbackPage} />
        <Route component={NotFound} />
      </Switch>
    </Suspense>
  );
}

function MobileHeader() {
  const isMobile = useIsMobile();
  const { toggleSidebar } = useSidebar();

  if (!isMobile) {
    return (
      <header className="flex items-center justify-between gap-2 p-2 border-b sticky top-0 z-50 bg-background">
        <SidebarTrigger data-testid="button-sidebar-toggle" />
        <div className="flex items-center gap-3">
          <ClockInButton />
          <ThemeToggle />
        </div>
      </header>
    );
  }

  return (
    <>
      <header className="flex items-center justify-between gap-2 px-3 py-2 border-b sticky top-0 z-50 bg-gradient-to-r from-teal-600 to-blue-600 text-white shadow-md">
        <button
          onClick={toggleSidebar}
          data-testid="button-sidebar-toggle-mobile"
          className="flex items-center gap-2 px-3 py-2.5 rounded-lg bg-white/30 hover:bg-white/40 active:bg-white/50 transition-colors border border-white/40 shadow-md"
        >
          <Menu className="h-7 w-7" />
          <span className="text-base font-bold tracking-wide">Menu</span>
        </button>
        <span className="text-sm font-bold tracking-wide">PayLink</span>
        <div className="flex items-center gap-2">
          <ClockInButton />
          <ThemeToggle />
        </div>
      </header>
    </>
  );
}

function AuthenticatedLayout() {
  const style = {
    "--sidebar-width": "16rem",
    "--sidebar-width-icon": "3rem",
  };
  const [location] = useLocation();
  const { containerRef, animateTransition } = usePageTransition();

  useKeyboardManager();

  useEffect(() => {
    animateTransition(location);
  }, [location, animateTransition]);

  return (
    <>
      <RuntimeErrorReporter />
      <SidebarProvider style={style as React.CSSProperties}>
        <div className="flex h-screen w-full overflow-hidden">
          <AppSidebar />
          <div className="flex flex-col flex-1 min-w-0 overflow-hidden">
            <ApiHealthBanner />
            <TrialBanner />
            <LicenseStatusBanner />
            <MobileHeader />
            <main className="flex-1 overflow-y-auto overflow-x-hidden pb-[calc(5rem+env(safe-area-inset-bottom))]">
              <div ref={containerRef} className="page-transition-container">
                <AppErrorBoundary area="tenant_app">
                  <AuthenticatedRouter />
                </AppErrorBoundary>
              </div>
            </main>
            <UpgradeModal />
          </div>
        </div>
      </SidebarProvider>
      <FeedbackButton />
    </>
  );
}

function RuntimeErrorReporter() {
  const { user } = useAuth();

  useEffect(() => {
    if (!user) return;
    const sent = new Set<string>();
    const postReport = (payload: Record<string, any>) => {
      const message = String(payload.message || "");
      const key = `${payload.source}:${message.slice(0, 180)}:${payload.route || window.location.pathname}`;
      if (sent.has(key)) return;
      sent.add(key);
      fetch("/api/app-doctor/reports", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          severity: "high",
          route: window.location.pathname + window.location.search,
          context: { userAgent: navigator.userAgent, url: window.location.href },
          ...payload,
        }),
      }).catch(() => {});
    };

    const onError = (event: ErrorEvent) => {
      postReport({
        source: "frontend_runtime",
        title: event.message || "Frontend runtime error",
        message: event.message || "Frontend runtime error",
        stack: event.error?.stack || null,
      });
    };
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      const reason: any = event.reason;
      postReport({
        source: "frontend_unhandled_rejection",
        title: reason?.message || "Unhandled promise rejection",
        message: reason?.message || String(reason || "Unhandled promise rejection"),
        stack: reason?.stack || null,
      });
    };

    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onUnhandledRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onUnhandledRejection);
    };
  }, [user]);

  return null;
}

// ─── Platform Console Router & Layout ────────────────────────────────────────

function PlatformRoleGuard({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const allowed = canAccessPlatformConsole(user?.role, user?.companyId);
  if (!allowed) {
    return (
      <section className="mx-auto max-w-lg px-6 py-12" data-testid="platform-access-denied">
        <h1 className="text-xl font-semibold">Platform Console access required</h1>
        <p className="mt-2 text-sm text-muted-foreground">Sign in with a platform account to manage tenants and company assignments.</p>
        <Link href="/app" className="mt-4 inline-block text-sm font-medium underline">Back to dashboard</Link>
      </section>
    );
  }
  return <>{children}</>;
}

// =============================================================================
// MYPAYLINK SCOPE LOCK
// This product is payroll/HR/workforce/finance infrastructure.
// Do not replace with CRM, sales, marketing, or LUXit flows.
// See: docs/project-scope-guardrails.md
// =============================================================================
function PlatformRouter() {
  return (
    <PlatformRoleGuard>
      <Suspense fallback={<PageLoader />}>
        <Switch>
          <Route path="/platform" component={PlatformHomePage} />
          <Route path="/platform/license-requests" component={LicenseRequestsPage} />
          <Route path="/platform/agreements" component={AgreementsPage} />
          <Route path="/platform/onboarding-projects" component={OnboardingProjectsPage} />
          <Route path="/platform/onboarding-templates" component={OnboardingTemplatesPage} />
          <Route path="/platform/engagement-feed" component={EngagementFeedPage} />
          <Route path="/platform/contractor-onboarding" component={OnboardingAdminPage} />
          <Route path="/platform/provisioning" component={ProvisioningPage} />
          <Route path="/platform/permissions" component={PermissionsPage} />
          <Route path="/platform/audit-log" component={AuditLogPage} />
          <Route path="/platform/billing" component={BillingPage} />
          <Route path="/platform/licenses" component={PlatformLicensesPage} />
          <Route path="/platform/feature-registry" component={FeatureRegistryPage} />
          <Route path="/platform/audit" component={PlatformAuditPage} />
          <Route path="/platform/app-doctor" component={AppDoctorPage} />
          <Route path="/platform/tenants" component={PlatformTenantsPage} />
          <Route path="/platform/gdpr-inventory" component={GdprInventoryPage} />
          <Route path="/platform/privacy-audit-log" component={PrivacyAuditLogPage} />
          <Route path="/platform/breach-response" component={BreachResponsePage} />
          <Route component={NotFound} />
        </Switch>
      </Suspense>
    </PlatformRoleGuard>
  );
}

function PlatformHeader() {
  const isMobile = useIsMobile();
  const { toggleSidebar } = useSidebar();

  if (!isMobile) {
    return (
      <header className="flex items-center justify-between gap-2 p-2 border-b sticky top-0 z-50 bg-background">
        <SidebarTrigger data-testid="button-platform-sidebar-toggle" />
        <div className="flex items-center gap-3">
          <ThemeToggle />
        </div>
      </header>
    );
  }

  return (
    <header className="flex items-center justify-between gap-2 px-3 py-2 border-b sticky top-0 z-50 bg-gradient-to-r from-slate-900 to-amber-900 text-white shadow-md">
      <button
        onClick={toggleSidebar}
        data-testid="button-platform-sidebar-toggle-mobile"
        className="flex items-center gap-2 px-3 py-2.5 rounded-lg bg-white/20 hover:bg-white/30 transition-colors"
      >
        <Menu className="h-6 w-6" />
        <span className="text-sm font-bold">Menu</span>
      </button>
      <span className="text-sm font-bold tracking-wide">Platform Console</span>
      <ThemeToggle />
    </header>
  );
}

function PlatformLayout() {
  const style = {
    "--sidebar-width": "16rem",
    "--sidebar-width-icon": "3rem",
  };

  return (
    <SidebarProvider style={style as React.CSSProperties}>
      <div className="flex h-screen w-full overflow-hidden">
        <PlatformSidebar />
        <div className="flex flex-col flex-1 min-w-0 overflow-hidden">
          <ApiHealthBanner />
          <PlatformHeader />
          <main className="flex-1 overflow-y-auto overflow-x-hidden pb-[calc(5rem+env(safe-area-inset-bottom))]">
            <AppErrorBoundary area="platform_console">
              <PlatformRouter />
            </AppErrorBoundary>
          </main>
        </div>
      </div>
      <FeedbackButton />
    </SidebarProvider>
  );
}

// ─── Old /app/* platform route → /platform/* redirects ───────────────────────

function PlatformRedirect({ to }: { to: string }) {
  const [, setLocation] = useLocation();
  useEffect(() => { setLocation(to); }, [to, setLocation]);
  return <div className="flex items-center justify-center min-h-screen"><Loader2 className="h-8 w-8 animate-spin text-muted-foreground" /></div>;
}

function OnboardingRedirect({ children }: { children: React.ReactNode }) {
  const { isTrial } = useTrial();
  const [location, setLocation] = useLocation();

  const { data: progress, isLoading: progressLoading } = useQuery<any>({
    queryKey: ["/api/onboarding/progress"],
    enabled: isTrial,
    staleTime: 30000,
  });

  useEffect(() => {
    if (!isTrial || progressLoading || !progress) return;
    if (!progress.onboarding_wizard_completed && location !== "/app/onboarding") {
      setLocation("/app/onboarding");
    }
  }, [isTrial, progressLoading, progress, location, setLocation]);

  return <>{children}</>;
}

function NativeFeatureInit() {
  const { user } = useAuth();
  const { setupPushListeners, requestPermission, registerToken, permissionState } = usePushNotifications();
  const [pushRequested, setPushRequested] = useState(false);

  useEffect(() => {
    const cleanup = setupPushListeners();
    return cleanup;
  }, [setupPushListeners]);

  useEffect(() => {
    if (user && permissionState === "granted") {
      registerToken();
    }
  }, [user, permissionState, registerToken]);

  useEffect(() => {
    if (user && !pushRequested && permissionState === "prompt") {
      setPushRequested(true);
      requestPermission().then((granted) => {
        if (granted) registerToken();
      });
    }
  }, [user, pushRequested, permissionState, requestPermission, registerToken]);

  return null;
}

let biometricRestoreAttemptedThisSession = false;

function BiometricGate({ children }: { children: React.ReactNode }) {
  const { user, isLoading } = useAuth();
  const { isEnabled, isAvailable, restoreSession } = useBiometricAuth();
  const [restoring, setRestoring] = useState(false);

  const runRestore = useCallback(() => {
    if (biometricRestoreAttemptedThisSession) return;
    biometricRestoreAttemptedThisSession = true;
    setRestoring(true);
    restoreSession().finally(() => setRestoring(false));
  }, [restoreSession]);

  useAppLifecycle(useCallback(() => {
    if (!user && isEnabled && isAvailable) {
      biometricRestoreAttemptedThisSession = false;
      runRestore();
    }
  }, [user, isEnabled, isAvailable, runRestore]));

  useEffect(() => {
    if (!isLoading && !user && isEnabled && isAvailable) {
      runRestore();
    }
  }, [isLoading, user, isEnabled, isAvailable, runRestore]);

  if (restoring) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return <>{children}</>;
}

function AppContent() {
  const { user, isLoading } = useAuth();
  const [location] = useLocation();

  if (location.startsWith("/portal/onboarding/")) {
    return (
      <Suspense fallback={<PageLoader />}>
        <PortalOnboardingPage />
      </Suspense>
    );
  }

  if (location.startsWith("/onboarding/")) {
    return (
      <Suspense fallback={<PageLoader />}>
        <OnboardingPortalPage />
      </Suspense>
    );
  }

  if (location.startsWith("/pay/")) {
    return (
      <Suspense fallback={<PageLoader />}>
        <PayInvoicePage />
      </Suspense>
    );
  }

  if (location.startsWith("/sign/onboarding-complete")) {
    return (
      <AppErrorBoundary area="onboarding_signed">
        <Suspense fallback={<PageLoader />}>
          <OnboardingSignedPage />
        </Suspense>
      </AppErrorBoundary>
    );
  }

  if (location.startsWith("/sign/contracts/")) {
    // Public signing route — no auth gate, so it also had no error boundary:
    // any render error or post-deploy chunk-load failure showed a BLANK page
    // (this is the Documenso "status route renders blank" report). Wrap it so a
    // failure shows a message / auto-reloads on a stale chunk and is reported.
    return (
      <AppErrorBoundary area="public_contract_signing">
        <Suspense fallback={<PageLoader />}>
          <ContractSigningPage />
        </Suspense>
      </AppErrorBoundary>
    );
  }

  if (location.startsWith("/proposal/")) {
    return (
      <Suspense fallback={<PageLoader />}>
        <ProposalPortalPage />
      </Suspense>
    );
  }

  if (location === "/clock-in" || location === "/time-clock") {
    return (
      <Suspense fallback={<PageLoader />}>
        <TimeClock />
      </Suspense>
    );
  }

  if (location === "/login") {
    if (!isLoading && user) {
      return <RedirectToApp />;
    }
    return (
      <BiometricGate>
        <Suspense fallback={<PageLoader />}>
          <LoginPage />
        </Suspense>
      </BiometricGate>
    );
  }

  // Public invite acceptance (PR 1 — SaaS identity/onboarding). No session yet;
  // the raw token in the query string is the credential.
  if (location === "/accept-invite") {
    return (
      <Suspense fallback={<PageLoader />}>
        <AcceptInvitePage />
      </Suspense>
    );
  }

  // Public contractor password setup (welcome email link). No session; the raw
  // token in the query string is the credential.
  if (location === "/contractor-password-setup") {
    return (
      <Suspense fallback={<PageLoader />}>
        <ContractorPasswordSetupPage />
      </Suspense>
    );
  }

  // Public email verification (Concierge Launch Option A, blocker 5). No
  // session yet; the raw token in the query string is the credential.
  if (location === "/verify-email") {
    return (
      <Suspense fallback={<PageLoader />}>
        <VerifyEmailPage />
      </Suspense>
    );
  }

  if (location === "/reset-password") {
    return (
      <Suspense fallback={<PageLoader />}>
        <ResetPasswordPage />
      </Suspense>
    );
  }

  // Public contractor access request (PR 2). No session; only ever creates a
  // pending request — never an account.
  if (location === "/contractor-signup") {
    return (
      <Suspense fallback={<PageLoader />}>
        <ContractorSignupPage />
      </Suspense>
    );
  }

  // Public job board (migration 0030). No session; the board code is
  // discovery only and nothing here can submit a proposal or application.
  if (location === "/jobs" || location === "/jobs/activate") {
    return (
      <Suspense fallback={<PageLoader />}>
        <JobBoardPublicRoute />
      </Suspense>
    );
  }

  if (isLoading) {
    return <PageLoader />;
  }

  if (!user) {
    // Root URL → approved marketing homepage; /clock-in handled above; all other paths → main login
    if (location === "/") {
      return (
        <Suspense fallback={<PageLoader />}>
          <MarketingHomePage />
        </Suspense>
      );
    }
    return (
      <BiometricGate>
        <RedirectToLogin />
      </BiometricGate>
    );
  }

  // Tenant gate: block access if subscription/billing is not valid
  // Platform users (no companyId) always pass through
  if (user.companyId && user.tenantGate && !user.tenantGate.allowed) {
    return <AccountBlocked gate={user.tenantGate} />;
  }

  // Limited applicant accounts get only the applicant portal — never the app
  // shell (sidebar, dashboard, push registration), whose APIs they cannot use.
  if (user.role === "applicant") {
    return (
      <Suspense fallback={<PageLoader />}>
        <ApplicantPortalPage />
      </Suspense>
    );
  }

  if (location.startsWith("/platform")) {
    return (
      <OnboardingRedirect>
        <NativeFeatureInit />
        <PlatformLayout />
      </OnboardingRedirect>
    );
  }

  return (
    <OnboardingRedirect>
      <NativeFeatureInit />
      <AuthenticatedLayout />
    </OnboardingRedirect>
  );
}

function RedirectToLogin() {
  const [location, setLocation] = useLocation();
  useEffect(() => {
    const returnTo = `${location}${window.location.search || ""}${window.location.hash || ""}`;
    setLocation(`/login?returnTo=${encodeURIComponent(returnTo)}`);
  }, [location, setLocation]);
  return <PageLoader />;
}

function RedirectToTimeClock() {
  const [, setLocation] = useLocation();
  useEffect(() => {
    setLocation("/time-clock");
  }, [setLocation]);
  return <PageLoader />;
}

function RedirectToApp() {
  const [, setLocation] = useLocation();
  useEffect(() => {
    setLocation("/app");
  }, [setLocation]);
  return <PageLoader />;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <TooltipProvider>
          <AuthProvider>
            <AppContent />
          </AuthProvider>
          <Toaster />
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

export default App;
