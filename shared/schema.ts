import { sql } from "drizzle-orm";
import { pgTable, text, varchar, integer, boolean, timestamp, numeric, date, pgEnum, serial, jsonb, bigint, uniqueIndex } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

export const workerTypeEnum = pgEnum("worker_type", ["employee", "contractor"]);
export const workerStatusEnum = pgEnum("worker_status", ["active", "inactive_temporary", "leave_illness", "leave_maternity", "leave_other", "terminated"]);
export const genderEnum = pgEnum("gender", ["unspecified", "male", "female"]);
export const payFrequencyEnum = pgEnum("pay_frequency", ["weekly", "biweekly", "semimonthly", "monthly"]);
export const entityTypeEnum = pgEnum("entity_type", ["c_corp", "s_corp", "llc", "sole_prop", "nonprofit_501c3", "partnership"]);
export const punchTypeEnum = pgEnum("punch_type", ["clock_in", "clock_out", "break_start", "break_end"]);
export const scheduleStatusEnum = pgEnum("schedule_status", ["draft", "published"]);
export const timesheetStatusEnum = pgEnum("timesheet_status", ["pending", "approved", "rejected"]);
export const payrollStatusEnum = pgEnum("payroll_status", ["draft", "processed", "paid", "approved", "submitted", "processing", "failed", "voided", "reversed"]);
export const jobStatusEnum = pgEnum("job_status", ["active", "completed", "cancelled", "on_hold"]);

export const enterprises = pgTable("enterprises", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  description: text("description"),
  website: text("website"),
  logoUrl: text("logo_url"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const companies = pgTable("companies", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  enterpriseId: varchar("enterprise_id"),
  legalEntityId: varchar("legal_entity_id"),
  name: text("name").notNull(),
  legalName: text("legal_name"),
  dba: text("dba"),
  ein: text("ein"),
  taxId: text("tax_id"),
  entityNumber: text("entity_number"),
  entityType: entityTypeEnum("entity_type").default("llc"),
  address: text("address"),
  city: text("city"),
  state: text("state"),
  zip: text("zip"),
  phone: text("phone"),
  website: text("website"),
  email: text("email"),
  logoUrl: text("logo_url"),
  iconUrl: text("icon_url"),
  tagline: text("tagline"),
  payFrequency: payFrequencyEnum("pay_frequency").default("biweekly"),
  overtimeThreshold: integer("overtime_threshold").default(40),
  overtimeMultiplier: numeric("overtime_multiplier").default("1.5"),
  breakPolicyMinutes: integer("break_policy_minutes").default(30),
  breakAfterHours: integer("break_after_hours").default(6),
  timeRoundingMinutes: integer("time_rounding_minutes").default(15),
  subscriptionStatus: text("subscription_status").default("active_paid"),
  planName: text("plan_name").default("starter"),
  trialStart: timestamp("trial_start"),
  trialEnd: timestamp("trial_end"),
  trialUsed: boolean("trial_used").default(false),
  billingActive: boolean("billing_active").default(false),
  paymentMethodOnFile: boolean("payment_method_on_file").default(false),
  isDemo: boolean("is_demo").default(false),
  nextCheckNumber: integer("next_check_number").default(1),
  stationEnforcementEnabled: boolean("station_enforcement_enabled").default(false),
  timezone: text("timezone").default("America/New_York"),
  timezoneConfirmed: boolean("timezone_confirmed").default(false),
  clockInGraceMinutes: integer("clock_in_grace_minutes").default(10),
  notifyMgrOnViolations: boolean("notify_mgr_on_violations").default(true),
  stripeFinancialAccountId: text("stripe_financial_account_id"),
  /** PayPal tenant subscription (migration 0041). Nullable. Stripe invoice columns are unchanged. */
  paypalSubscriptionId: text("paypal_subscription_id"),
  paypalPlanId: text("paypal_plan_id"),
  paypalQuantity: integer("paypal_quantity"),
  paypalNextBillingAt: timestamp("paypal_next_billing_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

/**
 * persons — global identity record for a human who may work at multiple
 * legal entities. A single person can have multiple worker records (one per
 * company/legal-entity). W-2/1099 and tax remittance are always per worker
 * (i.e. per legal employer), never per person. The person record is used only
 * for consolidated reporting and cross-company identity lookups.
 */
export const persons = pgTable("persons", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  firstName: text("first_name"),
  lastName: text("last_name"),
  email: text("email"),
  /** SSN — stored once at person level to avoid duplicates across employers */
  ssn: text("ssn"),
  /** Arbitrary external reference (e.g. HRIS global ID) */
  globalId: text("global_id").unique(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertPersonSchema = createInsertSchema(persons).omit({ id: true, createdAt: true });
export type Person = typeof persons.$inferSelect;
export type InsertPerson = z.infer<typeof insertPersonSchema>;

export const legalEntities = pgTable("legal_entities", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id"),
  status: text("status").default("active"),
  type: text("type").default("corporation"),
  classificationCode: text("classification_code"),
  legalName: text("legal_name").notNull(),
  tradeName: text("trade_name"),
  ein: text("ein"),
  startDate: date("start_date"),
  endDate: date("end_date"),
  address: text("address"),
  city: text("city"),
  state: text("state"),
  zip: text("zip"),
  country: text("country").default("US"),
  phone: text("phone"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const workers = pgTable("workers", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  /** Links this worker record to a global person identity.
   *  Null = person record not yet created.
   *  YTD and tax filings are scoped to (workerId, legalEntityId, year) — never personId. */
  personId: varchar("person_id").references(() => persons.id),
  firstName: text("first_name").notNull(),
  middleName: text("middle_name"),
  lastName: text("last_name").notNull(),
  email: text("email"),
  phone: text("phone"),
  workerType: workerTypeEnum("worker_type").notNull().default("employee"),
  status: workerStatusEnum("status").default("active"),
  jobTitle: text("job_title"),
  department: text("department"),
  payRate: numeric("pay_rate").notNull().default("0"),
  payType: text("pay_type").default("hourly"),
  hireDate: date("hire_date"),
  terminationDate: date("termination_date"),
  birthDate: date("birth_date"),
  isActive: boolean("is_active").default(true),
  isShareholder: boolean("is_shareholder").default(false),
  gender: genderEnum("gender").default("unspecified"),
  address: text("address"),
  address2: text("address_2"),
  city: text("city"),
  state: text("state"),
  zip: text("zip"),
  country: text("country").default("US"),
  ssn: text("ssn"),
  ethnicity: text("ethnicity"),
  employeeNumber: text("employee_number"),
  pin: text("pin"),
  currency: text("currency").default("USD"),
  workPhone: text("work_phone"),
  workPhoneExt: text("work_phone_ext"),
  homePhone: text("home_phone"),
  mobilePhone: text("mobile_phone"),
  fax: text("fax"),
  workEmail: text("work_email"),
  homeEmail: text("home_email"),
  note: text("note"),
  preferences: text("preferences"),
  tags: text("tags"),
  defaultBranchId: varchar("default_branch_id"),
  defaultDepartmentId: varchar("default_department_id"),
  policyGroupId: varchar("policy_group_id"),
  payPeriodScheduleId: varchar("pay_period_schedule_id"),
  groupId: varchar("group_id"),
  titleId: varchar("title_id"),
  positionId: varchar("position_id"),
  costCenterId: varchar("cost_center_id"),
  managerId: varchar("manager_id"),
  emergencyContactName: text("emergency_contact_name"),
  emergencyContactPhone: text("emergency_contact_phone"),
  contractorType: text("contractor_type").default("hourly"),
  workerGroup: text("worker_group").default("hourly_employee"),
  compensationType: text("compensation_type").default("hourly"), // hourly | salary | commission | hybrid
  /** W-4 filing status: single | married | head_of_household */
  w4FilingStatus: text("w4_filing_status").default("single"),
  /** Number of withholding allowances claimed (pre-2020 W-4 style) */
  w4Allowances: integer("w4_allowances").default(0),
  /** Additional withholding per period requested by employee ($) */
  additionalWithholding: numeric("additional_withholding").default("0"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const timePunches = pgTable("time_punches", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  workerId: varchar("worker_id").notNull().references(() => workers.id),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  punchType: punchTypeEnum("punch_type").notNull(),
  punchTime: timestamp("punch_time").notNull().defaultNow(),
  note: text("note"),
  approvalStatus: text("approval_status").default("approved"),
  approvedBy: varchar("approved_by"),
  scheduleId: varchar("schedule_id"),
  stationId: varchar("station_id"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const timeEntries = pgTable("time_entries", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  workerId: varchar("worker_id").notNull().references(() => workers.id),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  date: date("date").notNull(),
  clockIn: timestamp("clock_in"),
  clockOut: timestamp("clock_out"),
  breakMinutes: integer("break_minutes").default(0),
  totalHours: numeric("total_hours").default("0"),
  overtimeHours: numeric("overtime_hours").default("0"),
  doubleTimeHours: numeric("double_time_hours").default("0"),
  wageGroupId: varchar("wage_group_id"),
  status: timesheetStatusEnum("status").default("pending"),
  note: text("note"),
  scheduleId: varchar("schedule_id"),
  scheduledStart: timestamp("scheduled_start"),
  scheduledEnd: timestamp("scheduled_end"),
  scheduledHours: numeric("scheduled_hours"),
  lateMinutes: integer("late_minutes").default(0),
  earlyDepartureMinutes: integer("early_departure_minutes").default(0),
  isUnscheduled: boolean("is_unscheduled").default(false),
  source: text("source").default("manual"),
  tipsAmount: numeric("tips_amount").default("0"),
  payCategory: text("pay_category").default("regular"), // regular | commission_hours | volunteer | special_event
  overridePayRate: numeric("override_pay_rate"),         // if set, overrides worker default pay rate for this entry
  createdAt: timestamp("created_at").defaultNow(),
});

export const schedules = pgTable("schedules", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  workerId: varchar("worker_id").notNull().references(() => workers.id),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  date: date("date").notNull(),
  startTime: text("start_time").notNull(),
  endTime: text("end_time").notNull(),
  department: text("department"),
  jobId: varchar("job_id").references(() => jobs.id),
  positionId: varchar("position_id"),
  costCenterId: varchar("cost_center_id"),
  status: scheduleStatusEnum("status").default("draft"),
  note: text("note"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const payrollRuns = pgTable("payroll_runs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  periodStart: date("period_start").notNull(),
  periodEnd: date("period_end").notNull(),
  status: payrollStatusEnum("status").default("draft"),
  totalGross: numeric("total_gross").default("0"),
  totalNet: numeric("total_net").default("0"),
  totalHours: numeric("total_hours").default("0"),
  totalOvertimeHours: numeric("total_overtime_hours").default("0"),
  workerCount: integer("worker_count").default(0),
  processedAt: timestamp("processed_at"),
  payDate: date("pay_date"),
  useDirectDeposit: boolean("use_direct_deposit").default(true),
  isLocked: boolean("is_locked").default(false),
  fundingAccountId: varchar("funding_account_id"),
  achBatchId: varchar("ach_batch_id"),
  payrollSummaryId: varchar("payroll_summary_id"),
  createdAt: timestamp("created_at").defaultNow(),
  approvedAt: timestamp("approved_at"),
  approvedBy: varchar("approved_by"),
  achStatus: text("ach_status"),
  achSubmittedAt: timestamp("ach_submitted_at"),
  achSettledAt: timestamp("ach_settled_at"),
  lockedAt: timestamp("locked_at"),
  lockedBy: varchar("locked_by"),
  totalDeductions: numeric("total_deductions").default("0"),
  totalEmployerTaxes: numeric("total_employer_taxes").default("0"),
  totalReimbursements: numeric("total_reimbursements").default("0"),
  needsRecalculation: boolean("needs_recalculation").default(false),
  failureCode: text("failure_code"),
  failureReason: text("failure_reason"),
  voidedAt: timestamp("voided_at"),
  voidedBy: varchar("voided_by"),
  reversedAt: timestamp("reversed_at"),
  reversedBy: varchar("reversed_by"),
});

export const payrollItems = pgTable("payroll_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  payrollRunId: varchar("payroll_run_id").notNull().references(() => payrollRuns.id),
  workerId: varchar("worker_id").notNull().references(() => workers.id),
  regularHours: numeric("regular_hours").default("0"),
  overtimeHours: numeric("overtime_hours").default("0"),
  doubleTimeHours: numeric("double_time_hours").default("0"),
  regularPay: numeric("regular_pay").default("0"),
  overtimePay: numeric("overtime_pay").default("0"),
  doubleTimePay: numeric("double_time_pay").default("0"),
  grossPay: numeric("gross_pay").default("0"),
  deductions: numeric("deductions").default("0"),
  netPay: numeric("net_pay").default("0"),
  payRate: numeric("pay_rate").default("0"),
  payType: text("pay_type").default("hourly"),
  checkNumber: text("check_number"),
  ytdGross: numeric("ytd_gross").default("0"),
  ytdDeductions: numeric("ytd_deductions").default("0"),
  ytdNet: numeric("ytd_net").default("0"),
  paymentMethod: text("payment_method"),
  paymentPlatform: text("payment_platform"),
  payMethodId: varchar("pay_method_id"),
  commissionPay: numeric("commission_pay").default("0"),
  commissionHours: numeric("commission_hours").default("0"),
  commissionHourlyPay: numeric("commission_hourly_pay").default("0"),
  volunteerHours: numeric("volunteer_hours").default("0"),
  specialEventHours: numeric("special_event_hours").default("0"),
  specialEventPay: numeric("special_event_pay").default("0"),
  // ── Extended pay categories (Task 2 — all 15 categories) ─────────────────
  /** Base salary amount for this pay period (salary workers only) */
  salaryPay: numeric("salary_pay").default("0"),
  /** Bonus pay disbursed this period */
  bonusPay: numeric("bonus_pay").default("0"),
  /** Employer-collected tips paid through payroll */
  tipsPay: numeric("tips_pay").default("0"),
  /** Non-taxable reimbursements included in this paycheck */
  reimburseAmount: numeric("reimburse_amount").default("0"),
  /** PTO hours paid (hourly workers; salary workers: tracked, no additional pay) */
  ptoHours: numeric("pto_hours").default("0"),
  /** PTO pay (hourly workers only) */
  ptoPay: numeric("pto_pay").default("0"),
  /** Sick leave hours */
  sickHours: numeric("sick_hours").default("0"),
  /** Sick pay (hourly workers only) */
  sickPay: numeric("sick_pay").default("0"),
  /** Holiday pay hours */
  holidayHours: numeric("holiday_hours").default("0"),
  /** Holiday pay (hourly workers only) */
  holidayPay: numeric("holiday_pay").default("0"),
  /** Unpaid leave hours tracked this period */
  unpaidHours: numeric("unpaid_hours").default("0"),
  /** Salary dock for unpaid leave (salary workers only) */
  unpaidDeduction: numeric("unpaid_deduction").default("0"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const users = pgTable("users", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  username: text("username").notNull().unique(),
  password: text("password").notNull(),
  role: text("role").default("admin"),
  companyId: varchar("company_id"),
  workerId: varchar("worker_id"),
  firstName: text("first_name"),
  lastName: text("last_name"),
  isActive: boolean("is_active").default(true),
  /** AES-256-GCM encrypted TOTP secret (base32). Null = MFA not enrolled. */
  email: text("email"),
  totpSecret: text("totp_secret"),
  /** True once the user has enrolled and confirmed their TOTP code. */
  mfaEnabled: boolean("mfa_enabled").default(false),
  /** ISO timestamp at which the company admin enforced MFA for all users. */
  mfaEnforcedAt: timestamp("mfa_enforced_at"),
  /**
   * SaaS identity/onboarding (migration 0019). Additive, nullable — existing
   * accounts keep working with these unset. `invite_status` tracks how the
   * account came to exist: 'none' (created directly / legacy), 'invited'
   * (an account_invites row is outstanding, no password yet — there is no
   * users row until the invite is accepted, so in practice a users row is
   * only ever 'active' or 'suspended'), 'active', 'suspended'.
   */
  inviteStatus: text("invite_status").default("none"), // none | invited | active | suspended
  lastLoginAt: timestamp("last_login_at"),
  emailVerifiedAt: timestamp("email_verified_at"),
  /**
   * Concierge Launch Option A, blocker 5. Set TRUE only by the trial-signup
   * path; defaults FALSE so every pre-existing and every other
   * account-creation path (invites, provisioning, etc.) is unaffected — the
   * login-time verification gate only ever applies to accounts that opted
   * into it at creation.
   */
  emailVerificationRequired: boolean("email_verification_required").notNull().default(false),
  /**
   * Session hardening (migration 0037). Set to the current session id only
   * when SINGLE_SESSION_PER_USER is enabled. NULL means no session is bound.
   */
  activeSessionId: text("active_session_id"),
  createdAt: timestamp("created_at").defaultNow(),
});

/** Per-user password reset (migration 0038). Only the sha256 token hash is stored. */
export const passwordResetTokens = pgTable("password_reset_tokens", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  consumedAt: timestamp("consumed_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const divisions = pgTable("divisions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  name: text("name").notNull(),
  description: text("description"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const departments = pgTable("departments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  divisionId: varchar("division_id"),
  name: text("name").notNull(),
  code: text("code"),
  managerId: varchar("manager_id"),
  parentId: varchar("parent_id"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const branches = pgTable("branches", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  divisionId: varchar("division_id"),
  name: text("name").notNull(),
  code: text("code"),
  address: text("address"),
  city: text("city"),
  state: text("state"),
  zip: text("zip"),
  phone: text("phone"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const positions = pgTable("positions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  departmentId: varchar("department_id"),
  title: text("title").notNull(),
  description: text("description"),
  reportsToPositionId: varchar("reports_to_position_id"),
  salaryRangeMin: numeric("salary_range_min"),
  salaryRangeMax: numeric("salary_range_max"),
  isActive: boolean("is_active").default(true),
  isVolunteer: boolean("is_volunteer").default(false),
  payType: text("pay_type"),
  isTipped: boolean("is_tipped").default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

export const costCenters = pgTable("cost_centers", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  name: text("name").notNull(),
  code: text("code"),
  description: text("description"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const jobs = pgTable("jobs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  costCenterId: varchar("cost_center_id"),
  departmentId: varchar("department_id"),
  name: text("name").notNull(),
  description: text("description"),
  payType: text("pay_type").default("hourly"),
  defaultWage: numeric("default_wage"),
  startDate: date("start_date"),
  endDate: date("end_date"),
  status: jobStatusEnum("status").default("active"),
  isSpecialEvent: boolean("is_special_event").default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

export const accrualAccounts = pgTable("accrual_accounts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  name: text("name").notNull(),
  type: text("type").notNull().default("pto"),
  accrualRate: numeric("accrual_rate").default("0"),
  accrualFrequency: text("accrual_frequency").default("per_pay_period"),
  maxBalance: numeric("max_balance"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const accrualBalances = pgTable("accrual_balances", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  workerId: varchar("worker_id").notNull().references(() => workers.id),
  accrualAccountId: varchar("accrual_account_id").notNull().references(() => accrualAccounts.id),
  balance: numeric("balance").default("0"),
  usedHours: numeric("used_hours").default("0"),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const employeeContacts = pgTable("employee_contacts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  workerId: varchar("worker_id").notNull().references(() => workers.id),
  contactType: text("contact_type").notNull().default("emergency"),
  name: text("name").notNull(),
  relationship: text("relationship"),
  phone: text("phone"),
  email: text("email"),
  address: text("address"),
  isPrimary: boolean("is_primary").default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

export const payMethods = pgTable("pay_methods", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  workerId: varchar("worker_id").notNull().references(() => workers.id),
  methodType: text("method_type").notNull().default("direct_deposit"),
  bankName: text("bank_name"),
  accountType: text("account_type"),
  routingNumber: text("routing_number"),
  accountNumber: text("account_number"),
  isPrimary: boolean("is_primary").default(false),
  isActive: boolean("is_active").default(true),
  remittanceSourceId: varchar("remittance_source_id"),
  priority: integer("priority").default(1),
  amountType: text("amount_type").default("remainder"),
  amountValue: numeric("amount_value"),
  platform: text("platform"),
  handle: text("handle"),
  stripeBankAccountId: text("stripe_bank_account_id"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const payPeriods = pgTable("pay_periods", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  frequency: text("frequency").default("biweekly"),
  startDate: date("start_date").notNull(),
  endDate: date("end_date").notNull(),
  payDate: date("pay_date"),
  status: text("status").default("open"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const taxesDeductions = pgTable("taxes_deductions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  name: text("name").notNull(),
  type: text("type").notNull().default("tax"),
  category: text("category").default("mandatory_tax"),
  subcategory: text("subcategory"),
  calculationType: text("calculation_type").default("percentage"),
  rate: numeric("rate").default("0"),
  maxAmount: numeric("max_amount"),
  isEmployerPaid: boolean("is_employer_paid").default(false),
  isReferenceOnly: boolean("is_reference_only").default(false),
  appliesTo: text("applies_to").default("all"),
  isActive: boolean("is_active").default(true),
  remittanceAgencyId: varchar("remittance_agency_id"),
  effectiveDate: date("effective_date"),
  expiryDate: date("expiry_date"),
  /** Tax code linking this record to the engine (e.g. fed_income_tax, ss_employee, ca_sdi) */
  taxCode: text("tax_code"),
  /** State code for state-specific taxes (e.g. CA) */
  stateCode: text("state_code"),
  /** pre_tax = reduces federal/state taxable wages; post_tax = only reduces net pay */
  deductionTiming: text("deduction_timing").default("post_tax"),
  /** True if this is a taxable fringe benefit (adds to taxable wages) */
  isTaxableBenefit: boolean("is_taxable_benefit").default(false),
  /** True if this is a non-taxable reimbursement (excluded from tax bases) */
  isReimbursement: boolean("is_reimbursement").default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

export const policyGroups = pgTable("policy_groups", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  name: text("name").notNull(),
  description: text("description"),
  isDefault: boolean("is_default").default(false),
  regularTimePolicyId: varchar("regular_time_policy_id"),
  overtimePolicyId: varchar("overtime_policy_id"),
  premiumPolicyId: varchar("premium_policy_id"),
  mealPolicyId: varchar("meal_policy_id"),
  breakPolicyId: varchar("break_policy_id"),
  schedulePolicyId: varchar("schedule_policy_id"),
  exceptionPolicyId: varchar("exception_policy_id"),
  accrualPolicyId: varchar("accrual_policy_id"),
  absencePolicyId: varchar("absence_policy_id"),
  holidayPolicyId: varchar("holiday_policy_id"),
  roundingPolicyId: varchar("rounding_policy_id"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const payCodes = pgTable("pay_codes", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  code: text("code").notNull(),
  name: text("name").notNull(),
  type: text("type").default("regular"),
  rate: numeric("rate"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const holidays = pgTable("holidays", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  name: text("name").notNull(),
  date: date("date").notNull(),
  isRecurring: boolean("is_recurring").default(false),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const qualifications = pgTable("qualifications", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  workerId: varchar("worker_id").references(() => workers.id),
  type: text("type").notNull().default("skill"),
  name: text("name").notNull(),
  description: text("description"),
  level: text("level"),
  expirationDate: date("expiration_date"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const reviews = pgTable("reviews", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  workerId: varchar("worker_id").notNull().references(() => workers.id),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  reviewDate: date("review_date").notNull(),
  reviewerName: text("reviewer_name"),
  rating: integer("rating"),
  notes: text("notes"),
  status: text("status").default("pending"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const recurringSchedules = pgTable("recurring_schedules", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  workerId: varchar("worker_id").notNull().references(() => workers.id),
  name: text("name"),
  dayOfWeek: integer("day_of_week").notNull(),
  startTime: text("start_time").notNull(),
  endTime: text("end_time").notNull(),
  effectiveFrom: date("effective_from"),
  effectiveTo: date("effective_to"),
  department: text("department"),
  jobId: varchar("job_id").references(() => jobs.id),
  positionId: varchar("position_id"),
  costCenterId: varchar("cost_center_id"),
  note: text("note"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const remittanceSources = pgTable("remittance_sources", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  name: text("name").notNull(),
  status: text("status").default("enabled"),
  type: text("type").notNull().default("check"),
  country: text("country").default("US"),
  currency: text("currency").default("USD"),
  lastCheckNumber: integer("last_check_number").default(0),
  lastBatchNumber: integer("last_batch_number").default(0),
  routingNumber: text("routing_number"),
  accountNumber: text("account_number"),
  institution: text("institution"),
  bankTransit: text("bank_transit"),
  bankAccount: text("bank_account"),
  verticalAlignment: numeric("vertical_alignment").default("0"),
  horizontalAlignment: numeric("horizontal_alignment").default("0"),
  calibrationConfig: jsonb("calibration_config").$type<{
    globalTop?: number;
    globalLeft?: number;
    dateTop?: number;
    amountWordsTop?: number;
    memoTop?: number;
    signatureTop?: number;
    returnAddrOffsetX?: number;
    returnAddrOffsetY?: number;
    toAddrOffsetX?: number;
    toAddrOffsetY?: number;
  } | null>().default(null),
  signatureUrl: text("signature_url"),
  businessNumber: text("business_number"),
  immediateOrigin: text("immediate_origin"),
  immediateOriginName: text("immediate_origin_name"),
  immediateDest: text("immediate_dest"),
  immediateDestName: text("immediate_dest_name"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const remittanceAgencies = pgTable("remittance_agencies", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  name: text("name").notNull(),
  status: text("status").default("enabled"),
  type: text("type").notNull().default("federal"),
  country: text("country").default("US"),
  provinceState: text("province_state"),
  district: text("district"),
  agency: text("agency"),
  startDate: date("start_date"),
  endDate: date("end_date"),
  contactWorkerId: varchar("contact_worker_id"),
  remittanceSourceId: varchar("remittance_source_id"),
  businessDayRule: text("business_day_rule").default("no"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const remittanceAgencyEvents = pgTable("remittance_agency_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  agencyId: varchar("agency_id").notNull().references(() => remittanceAgencies.id),
  status: text("status").default("enabled"),
  type: text("type").default("payment"),
  frequency: text("frequency").default("quarterly"),
  dueDateDelayDays: integer("due_date_delay_days").default(0),
  effectiveDate: date("effective_date"),
  reminderDays: integer("reminder_days").default(7),
  reminderWorkerId: varchar("reminder_worker_id"),
  primaryMonth: integer("primary_month"),
  primaryDayOfMonth: integer("primary_day_of_month"),
  secondaryMonth: integer("secondary_month"),
  secondaryDayOfMonth: integer("secondary_day_of_month"),
  dayOfMonth: integer("day_of_month"),
  monthOfQuarter: integer("month_of_quarter"),
  lastProcessedDate: date("last_processed_date"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const payStubAccounts = pgTable("pay_stub_accounts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  legalEntityId: varchar("legal_entity_id").references(() => legalEntities.id),
  name: text("name").notNull(),
  status: text("status").default("enabled"),
  type: text("type").notNull().default("earning"),
  displayOrder: integer("display_order").default(0),
  accrualAccountId: varchar("accrual_account_id"),
  debitAccount: text("debit_account"),
  creditAccount: text("credit_account"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const payStubAmendments = pgTable("pay_stub_amendments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  workerId: varchar("worker_id").notNull().references(() => workers.id),
  payStubAccountId: varchar("pay_stub_account_id"),
  amendmentType: text("amendment_type").default("earning"),
  status: text("status").default("active"),
  amountType: text("amount_type").default("fixed"),
  rate: numeric("rate").default("0"),
  units: numeric("units").default("0"),
  amount: numeric("amount").default("0"),
  percent: numeric("percent").default("0"),
  description: text("description"),
  publicNote: text("public_note"),
  effectiveDate: date("effective_date"),
  endDate: date("end_date"),
  isRecurring: boolean("is_recurring").default(false),
  appliedPayrollRunId: varchar("applied_payroll_run_id"),
  appliedAt: timestamp("applied_at"),
  approvalStatus: text("approval_status").default("pending"),
  approvedBy: varchar("approved_by"),
  approvedAt: timestamp("approved_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const payStubTransactions = pgTable("pay_stub_transactions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  payrollItemId: varchar("payroll_item_id").references(() => payrollItems.id),
  workerId: varchar("worker_id").notNull().references(() => workers.id),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  remittanceSourceId: varchar("remittance_source_id"),
  status: text("status").default("pending"),
  paymentMethod: text("payment_method").default("check"),
  transactionDate: date("transaction_date"),
  amount: numeric("amount").default("0"),
  checkNumber: text("check_number"),
  batchNumber: text("batch_number"),
  reference: text("reference"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const payPeriodSchedules = pgTable("pay_period_schedules", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  name: text("name").notNull(),
  description: text("description"),
  type: text("type").notNull().default("biweekly"),
  anchorDate: date("anchor_date"),
  transactionDayOffset: integer("transaction_day_offset").default(3),
  semiMonthlyDay1: integer("semi_monthly_day1").default(1),
  semiMonthlyDay2: integer("semi_monthly_day2").default(15),
  annualPayPeriods: integer("annual_pay_periods"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const employeeTitles = pgTable("employee_titles", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  name: text("name").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const employeeGroups = pgTable("employee_groups", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  name: text("name").notNull(),
  parentId: varchar("parent_id"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const wageHistory = pgTable("wage_history", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  workerId: varchar("worker_id").notNull().references(() => workers.id),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  wageType: text("wage_type").notNull().default("hourly"),
  wage: numeric("wage").notNull().default("0"),
  effectiveDate: date("effective_date").notNull(),
  averageHoursPerWeek: numeric("average_hours_per_week").default("40"),
  laborBurdenPercent: numeric("labor_burden_percent").default("0"),
  note: text("note"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const newHireDefaults = pgTable("new_hire_defaults", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  name: text("name").notNull(),
  displayOrder: integer("display_order").default(0),
  defaultWorkerType: text("default_worker_type").default("employee"),
  defaultPayType: text("default_pay_type").default("hourly"),
  defaultDepartment: text("default_department"),
  defaultBranchId: varchar("default_branch_id"),
  defaultPolicyGroupId: varchar("default_policy_group_id"),
  defaultPayPeriodScheduleId: varchar("default_pay_period_schedule_id"),
  defaultCurrency: text("default_currency").default("USD"),
  defaultCountry: text("default_country").default("US"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const payFormulas = pgTable("pay_formulas", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  name: text("name").notNull(),
  payType: text("pay_type").default("pay_multiplied_by_factor"),
  accrualAccountId: varchar("accrual_account_id"),
  accrualRate: numeric("accrual_rate").default("1.0"),
  wageSourceType: text("wage_source_type").default("hourly_rate"),
  wageSourceContributingShiftId: varchar("wage_source_contributing_shift_id"),
  wageGroup: text("wage_group"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const contributingPayCodes = pgTable("contributing_pay_codes", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  name: text("name").notNull(),
  payCodeIds: text("pay_code_ids"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const contributingShifts = pgTable("contributing_shifts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  name: text("name").notNull(),
  shiftTypeCode: text("shift_type_code"),
  contributingPayCodeId: varchar("contributing_pay_code_id"),
  contributesToOvertime: boolean("contributes_to_overtime").default(true),
  contributesToAccrual: boolean("contributes_to_accrual").default(true),
  contributesToPremium: boolean("contributes_to_premium").default(true),
  contributesToCompliance: boolean("contributes_to_compliance").default(true),
  filterType: text("filter_type").default("date"),
  includeHolidayType: text("include_holiday_type").default("no_effect"),
  sunFilter: boolean("sun_filter").default(true),
  monFilter: boolean("mon_filter").default(true),
  tueFilter: boolean("tue_filter").default(true),
  wedFilter: boolean("wed_filter").default(true),
  thuFilter: boolean("thu_filter").default(true),
  friFilter: boolean("fri_filter").default(true),
  satFilter: boolean("sat_filter").default(true),
  startDate: date("start_date"),
  endDate: date("end_date"),
  startTime: text("start_time"),
  endTime: text("end_time"),
  branchIds: text("branch_ids"),
  departmentIds: text("department_ids"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const regularTimePolicies = pgTable("regular_time_policies", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  name: text("name").notNull(),
  calculationOrder: integer("calculation_order").default(9999),
  contributingShiftId: varchar("contributing_shift_id"),
  payCodeId: varchar("pay_code_id"),
  payFormulaId: varchar("pay_formula_id"),
  maxTime: numeric("max_time"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const overtimePolicies = pgTable("overtime_policies", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  name: text("name").notNull(),
  type: text("type").default("daily"),
  triggerTime: numeric("trigger_time").default("8"),
  rate: numeric("rate").default("1.5"),
  payCodeId: varchar("pay_code_id"),
  payFormulaId: varchar("pay_formula_id"),
  contributingShiftId: varchar("contributing_shift_id"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const premiumPolicies = pgTable("premium_policies", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  name: text("name").notNull(),
  type: text("type").default("date_time"),
  payCodeId: varchar("pay_code_id"),
  payFormulaId: varchar("pay_formula_id"),
  startDate: date("start_date"),
  endDate: date("end_date"),
  startTime: text("start_time"),
  endTime: text("end_time"),
  dailyTriggerHours: numeric("daily_trigger_hours"),
  weeklyTriggerHours: numeric("weekly_trigger_hours"),
  effectiveDays: text("effective_days"),
  holidayHandling: text("holiday_handling").default("no_effect"),
  branchIds: text("branch_ids"),
  departmentIds: text("department_ids"),
  minimumTime: numeric("minimum_time"),
  maximumTime: numeric("maximum_time"),
  includePartialPunches: boolean("include_partial_punches").default(false),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const mealPolicies = pgTable("meal_policies", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  name: text("name").notNull(),
  type: text("type").default("normal"),
  activeAfter: numeric("active_after").default("5"),
  mealTime: numeric("meal_time").default("0.5"),
  payCodeId: varchar("pay_code_id"),
  payFormulaId: varchar("pay_formula_id"),
  startWindow: numeric("start_window"),
  windowLength: numeric("window_length"),
  autoDetectBy: text("auto_detect_by").default("time_window"),
  minPunchTime: numeric("min_punch_time"),
  maxPunchTime: numeric("max_punch_time"),
  includeMultipleMeals: boolean("include_multiple_meals").default(false),
  allocationType: text("allocation_type").default("proportional"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const breakPolicies = pgTable("break_policies", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  name: text("name").notNull(),
  type: text("type").default("normal"),
  activeAfter: numeric("active_after").default("4"),
  breakTime: numeric("break_time").default("0.25"),
  payCodeId: varchar("pay_code_id"),
  payFormulaId: varchar("pay_formula_id"),
  startWindow: numeric("start_window"),
  windowLength: numeric("window_length"),
  autoDetectBy: text("auto_detect_by").default("time_window"),
  minPunchTime: numeric("min_punch_time"),
  maxPunchTime: numeric("max_punch_time"),
  includeMultipleBreaks: boolean("include_multiple_breaks").default(false),
  allocationType: text("allocation_type").default("proportional"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const schedulePolicies = pgTable("schedule_policies", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  name: text("name").notNull(),
  mealPolicyId: varchar("meal_policy_id"),
  breakPolicyIds: text("break_policy_ids"),
  regularTimePolicyAction: text("regular_time_policy_action").default("include"),
  regularTimePolicyIds: text("regular_time_policy_ids"),
  overtimePolicyAction: text("overtime_policy_action").default("include"),
  overtimePolicyIds: text("overtime_policy_ids"),
  premiumPolicyAction: text("premium_policy_action").default("include"),
  premiumPolicyIds: text("premium_policy_ids"),
  fullShiftAbsencePolicyId: varchar("full_shift_absence_policy_id"),
  partialShiftAbsencePolicyId: varchar("partial_shift_absence_policy_id"),
  startStopWindow: numeric("start_stop_window").default("1"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const exceptionPolicies = pgTable("exception_policies", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  name: text("name").notNull(),
  exceptionType: text("exception_type").default("missed_punch"),
  severity: text("severity").default("medium"),
  grace: numeric("grace").default("0"),
  watchWindow: numeric("watch_window").default("0"),
  emailNotification: boolean("email_notification").default(false),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const accrualPolicies = pgTable("accrual_policies", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  name: text("name").notNull(),
  type: text("type").default("standard"),
  accrualAccountId: varchar("accrual_account_id"),
  contributingShiftId: varchar("contributing_shift_id"),
  lengthOfServiceUnit: text("length_of_service_unit").default("years"),
  applyFrequency: text("apply_frequency").default("per_pay_period"),
  milestoneRolloverHireDate: boolean("milestone_rollover_hire_date").default(false),
  minimumEmployedDays: integer("minimum_employed_days").default(0),
  enableOpeningBalance: boolean("enable_opening_balance").default(false),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const accrualPolicyMilestones = pgTable("accrual_policy_milestones", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  accrualPolicyId: varchar("accrual_policy_id").notNull().references(() => accrualPolicies.id),
  lengthOfService: numeric("length_of_service").default("0"),
  accrualRate: numeric("accrual_rate").default("0"),
  maxBalance: numeric("max_balance"),
  annualMaxBalance: numeric("annual_max_balance"),
  rolloverTime: numeric("rollover_time"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const absencePolicies = pgTable("absence_policies", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  name: text("name").notNull(),
  type: text("type").default("accrual_based"),
  payCodeId: varchar("pay_code_id"),
  payFormulaId: varchar("pay_formula_id"),
  accrualAccountId: varchar("accrual_account_id"),
  rateType: text("rate_type").default("multiplied_by_factor"),
  rateFactor: numeric("rate_factor").default("1.0"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const holidayPolicies = pgTable("holiday_policies", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  name: text("name").notNull(),
  defaultSchedule: text("default_schedule").default("none"),
  eligibleAfterDays: integer("eligible_after_days").default(0),
  minimumWorkedBeforeDays: integer("minimum_worked_before_days").default(0),
  minimumWorkedAfterDays: integer("minimum_worked_after_days").default(0),
  workedOnHolidayType: text("worked_on_holiday_type").default("paid"),
  absencePolicyId: varchar("absence_policy_id"),
  averageTimeMethod: text("average_time_method").default("daily"),
  averageTimeDays: integer("average_time_days").default(30),
  forceOverTimePolicy: boolean("force_over_time_policy").default(false),
  contributingShiftIds: text("contributing_shift_ids"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const roundingPolicies = pgTable("rounding_policies", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  name: text("name").notNull(),
  roundType: text("round_type").default("day_total"),
  punchType: text("punch_type"),
  interval: integer("interval_minutes").default(15),
  grace: integer("grace_minutes").default(3),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertEnterpriseSchema = createInsertSchema(enterprises).omit({ id: true, createdAt: true });
export const insertCompanySchema = createInsertSchema(companies).omit({ id: true, createdAt: true });
export const insertDivisionSchema = createInsertSchema(divisions).omit({ id: true, createdAt: true });
export const insertPositionSchema = createInsertSchema(positions).omit({ id: true, createdAt: true });
export const insertCostCenterSchema = createInsertSchema(costCenters).omit({ id: true, createdAt: true });
export const insertJobSchema = createInsertSchema(jobs).omit({ id: true, createdAt: true });
export const insertWorkerSchema = createInsertSchema(workers).omit({ id: true, createdAt: true });
export const insertTimePunchSchema = createInsertSchema(timePunches).omit({ id: true, createdAt: true });
export const insertTimeEntrySchema = createInsertSchema(timeEntries).omit({ id: true, createdAt: true });
export const insertScheduleSchema = createInsertSchema(schedules).omit({ id: true, createdAt: true });
export const insertPayrollRunSchema = createInsertSchema(payrollRuns).omit({ id: true, createdAt: true });
export const insertPayrollItemSchema = createInsertSchema(payrollItems).omit({ id: true, createdAt: true });
export const insertUserSchema = createInsertSchema(users).omit({ id: true, createdAt: true });
export const insertDepartmentSchema = createInsertSchema(departments).omit({ id: true, createdAt: true });
export const insertBranchSchema = createInsertSchema(branches).omit({ id: true, createdAt: true });
export const insertAccrualAccountSchema = createInsertSchema(accrualAccounts).omit({ id: true, createdAt: true });
export const insertAccrualBalanceSchema = createInsertSchema(accrualBalances).omit({ id: true });
export const insertEmployeeContactSchema = createInsertSchema(employeeContacts).omit({ id: true, createdAt: true });
export const insertPayMethodSchema = createInsertSchema(payMethods).omit({ id: true, createdAt: true });
export const insertPayPeriodSchema = createInsertSchema(payPeriods).omit({ id: true, createdAt: true });
export const insertTaxDeductionSchema = createInsertSchema(taxesDeductions).omit({ id: true, createdAt: true });
export const insertPolicyGroupSchema = createInsertSchema(policyGroups).omit({ id: true, createdAt: true });
export const insertPayCodeSchema = createInsertSchema(payCodes).omit({ id: true, createdAt: true });
export const insertHolidaySchema = createInsertSchema(holidays).omit({ id: true, createdAt: true });
export const insertQualificationSchema = createInsertSchema(qualifications).omit({ id: true, createdAt: true });
export const insertReviewSchema = createInsertSchema(reviews).omit({ id: true, createdAt: true });
export const insertRecurringScheduleSchema = createInsertSchema(recurringSchedules).omit({ id: true, createdAt: true });
export const insertRemittanceSourceSchema = createInsertSchema(remittanceSources).omit({ id: true, createdAt: true });
export const insertRemittanceAgencySchema = createInsertSchema(remittanceAgencies).omit({ id: true, createdAt: true });
export const insertRemittanceAgencyEventSchema = createInsertSchema(remittanceAgencyEvents).omit({ id: true, createdAt: true });
export const insertPayStubAccountSchema = createInsertSchema(payStubAccounts).omit({ id: true, createdAt: true });
export const insertPayStubAmendmentSchema = createInsertSchema(payStubAmendments).omit({ id: true, createdAt: true });
export const insertPayStubTransactionSchema = createInsertSchema(payStubTransactions).omit({ id: true, createdAt: true });
export const insertPayPeriodScheduleSchema = createInsertSchema(payPeriodSchedules).omit({ id: true, createdAt: true });
export const insertEmployeeTitleSchema = createInsertSchema(employeeTitles).omit({ id: true, createdAt: true });
export const insertEmployeeGroupSchema = createInsertSchema(employeeGroups).omit({ id: true, createdAt: true });
export const insertWageHistorySchema = createInsertSchema(wageHistory).omit({ id: true, createdAt: true });
export const insertNewHireDefaultsSchema = createInsertSchema(newHireDefaults).omit({ id: true, createdAt: true });
export const insertPayFormulaSchema = createInsertSchema(payFormulas).omit({ id: true, createdAt: true });
export const insertContributingPayCodeSchema = createInsertSchema(contributingPayCodes).omit({ id: true, createdAt: true });
export const insertContributingShiftSchema = createInsertSchema(contributingShifts).omit({ id: true, createdAt: true });
export const insertRegularTimePolicySchema = createInsertSchema(regularTimePolicies).omit({ id: true, createdAt: true });
export const insertOvertimePolicySchema = createInsertSchema(overtimePolicies).omit({ id: true, createdAt: true });
export const insertPremiumPolicySchema = createInsertSchema(premiumPolicies).omit({ id: true, createdAt: true });
export const insertMealPolicySchema = createInsertSchema(mealPolicies).omit({ id: true, createdAt: true });
export const insertBreakPolicySchema = createInsertSchema(breakPolicies).omit({ id: true, createdAt: true });
export const insertSchedulePolicySchema = createInsertSchema(schedulePolicies).omit({ id: true, createdAt: true });
export const insertExceptionPolicySchema = createInsertSchema(exceptionPolicies).omit({ id: true, createdAt: true });
export const insertAccrualPolicySchema = createInsertSchema(accrualPolicies).omit({ id: true, createdAt: true });
export const insertAccrualPolicyMilestoneSchema = createInsertSchema(accrualPolicyMilestones).omit({ id: true, createdAt: true });
export const insertAbsencePolicySchema = createInsertSchema(absencePolicies).omit({ id: true, createdAt: true });
export const insertHolidayPolicySchema = createInsertSchema(holidayPolicies).omit({ id: true, createdAt: true });
export const insertRoundingPolicySchema = createInsertSchema(roundingPolicies).omit({ id: true, createdAt: true });
export const insertLegalEntitySchema = createInsertSchema(legalEntities).omit({ id: true, createdAt: true });

export const checkTemplates = pgTable("check_templates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  name: text("name").notNull(),
  templateType: text("template_type").default("standard"),
  layoutConfig: text("layout_config").default("{}"),
  isDefault: boolean("is_default").default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertCheckTemplateSchema = createInsertSchema(checkTemplates).omit({ id: true, createdAt: true });

export const workerDocuments = pgTable("worker_documents", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  workerId: varchar("worker_id").references(() => workers.id).notNull(),
  name: text("name").notNull(),
  documentType: text("document_type").default("other"),
  fileUrl: text("file_url").notNull(),
  notes: text("notes"),
  uploadedAt: timestamp("uploaded_at").defaultNow(),
});

export const insertWorkerDocumentSchema = createInsertSchema(workerDocuments).omit({ id: true, uploadedAt: true });

export const roleScopeEnum = pgEnum("role_scope", ["enterprise", "company", "department", "branch"]);

export const roles = pgTable("roles", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull().unique(),
  description: text("description"),
  level: integer("level").notNull().default(5),
  isSystem: boolean("is_system").default(false),
  capabilities: text("capabilities"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const rolePermissions = pgTable("role_permissions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  roleId: varchar("role_id").notNull().references(() => roles.id, { onDelete: "cascade" }),
  resource: text("resource").notNull(),
  canView: boolean("can_view").default(false),
  canCreate: boolean("can_create").default(false),
  canEdit: boolean("can_edit").default(false),
  canDelete: boolean("can_delete").default(false),
  canExport: boolean("can_export").default(false),
  canApprove: boolean("can_approve").default(false),
  canConfigure: boolean("can_configure").default(false),
  canViewOwn: boolean("can_view_own").default(false),
  canEditOwn: boolean("can_edit_own").default(false),
  canViewSubordinates: boolean("can_view_subordinates").default(false),
  canEditSubordinates: boolean("can_edit_subordinates").default(false),
  canApproveSubordinates: boolean("can_approve_subordinates").default(false),
  canViewDepartment: boolean("can_view_department").default(false),
  canEditDepartment: boolean("can_edit_department").default(false),
  canViewCompany: boolean("can_view_company").default(false),
  canEditCompany: boolean("can_edit_company").default(false),
  canApproveDepartment: boolean("can_approve_department").default(false),
  canApproveCompany: boolean("can_approve_company").default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

export const userRoles = pgTable("user_roles", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  roleId: varchar("role_id").notNull().references(() => roles.id, { onDelete: "cascade" }),
  scopeType: roleScopeEnum("scope_type").default("company"),
  scopeId: varchar("scope_id"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertRoleSchema = createInsertSchema(roles).omit({ id: true, createdAt: true });
export const insertRolePermissionSchema = createInsertSchema(rolePermissions).omit({ id: true, createdAt: true });
export const insertUserRoleSchema = createInsertSchema(userRoles).omit({ id: true, createdAt: true });

export type Role = typeof roles.$inferSelect;
export type InsertRole = z.infer<typeof insertRoleSchema>;
export type RolePermission = typeof rolePermissions.$inferSelect;
export type InsertRolePermission = z.infer<typeof insertRolePermissionSchema>;
export type UserRole = typeof userRoles.$inferSelect;
export type InsertUserRole = z.infer<typeof insertUserRoleSchema>;

export type Enterprise = typeof enterprises.$inferSelect;
export type InsertEnterprise = z.infer<typeof insertEnterpriseSchema>;
export type Company = typeof companies.$inferSelect;
export type InsertCompany = z.infer<typeof insertCompanySchema>;
export type Division = typeof divisions.$inferSelect;
export type InsertDivision = z.infer<typeof insertDivisionSchema>;
export type Position = typeof positions.$inferSelect;
export type InsertPosition = z.infer<typeof insertPositionSchema>;
export type CostCenter = typeof costCenters.$inferSelect;
export type InsertCostCenter = z.infer<typeof insertCostCenterSchema>;
export type Job = typeof jobs.$inferSelect;
export type InsertJob = z.infer<typeof insertJobSchema>;
export type Worker = typeof workers.$inferSelect;
export type InsertWorker = z.infer<typeof insertWorkerSchema>;
export type TimePunch = typeof timePunches.$inferSelect;
export type InsertTimePunch = z.infer<typeof insertTimePunchSchema>;
export type TimeEntry = typeof timeEntries.$inferSelect;
export type InsertTimeEntry = z.infer<typeof insertTimeEntrySchema>;
export type Schedule = typeof schedules.$inferSelect;
export type InsertSchedule = z.infer<typeof insertScheduleSchema>;
export type PayrollRun = typeof payrollRuns.$inferSelect;
export type InsertPayrollRun = z.infer<typeof insertPayrollRunSchema>;
export type PayrollItem = typeof payrollItems.$inferSelect;
export type InsertPayrollItem = z.infer<typeof insertPayrollItemSchema>;
export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof users.$inferSelect;
export type Department = typeof departments.$inferSelect;
export type InsertDepartment = z.infer<typeof insertDepartmentSchema>;
export type Branch = typeof branches.$inferSelect;
export type InsertBranch = z.infer<typeof insertBranchSchema>;
export type AccrualAccount = typeof accrualAccounts.$inferSelect;
export type InsertAccrualAccount = z.infer<typeof insertAccrualAccountSchema>;
export type AccrualBalance = typeof accrualBalances.$inferSelect;
export type InsertAccrualBalance = z.infer<typeof insertAccrualBalanceSchema>;
export type EmployeeContact = typeof employeeContacts.$inferSelect;
export type InsertEmployeeContact = z.infer<typeof insertEmployeeContactSchema>;
export type PayMethod = typeof payMethods.$inferSelect;
export type InsertPayMethod = z.infer<typeof insertPayMethodSchema>;
export type PayPeriod = typeof payPeriods.$inferSelect;
export type InsertPayPeriod = z.infer<typeof insertPayPeriodSchema>;
export type TaxDeduction = typeof taxesDeductions.$inferSelect;
export type InsertTaxDeduction = z.infer<typeof insertTaxDeductionSchema>;
export type PolicyGroup = typeof policyGroups.$inferSelect;
export type InsertPolicyGroup = z.infer<typeof insertPolicyGroupSchema>;
export type PayCode = typeof payCodes.$inferSelect;
export type InsertPayCode = z.infer<typeof insertPayCodeSchema>;
export type Holiday = typeof holidays.$inferSelect;
export type InsertHoliday = z.infer<typeof insertHolidaySchema>;
export type Qualification = typeof qualifications.$inferSelect;
export type InsertQualification = z.infer<typeof insertQualificationSchema>;
export type Review = typeof reviews.$inferSelect;
export type InsertReview = z.infer<typeof insertReviewSchema>;
export type RecurringSchedule = typeof recurringSchedules.$inferSelect;
export type InsertRecurringSchedule = z.infer<typeof insertRecurringScheduleSchema>;
export type RemittanceSource = typeof remittanceSources.$inferSelect;
export type InsertRemittanceSource = typeof remittanceSources.$inferInsert;
export type RemittanceAgency = typeof remittanceAgencies.$inferSelect;
export type InsertRemittanceAgency = z.infer<typeof insertRemittanceAgencySchema>;
export type RemittanceAgencyEvent = typeof remittanceAgencyEvents.$inferSelect;
export type InsertRemittanceAgencyEvent = z.infer<typeof insertRemittanceAgencyEventSchema>;
export type PayStubAccount = typeof payStubAccounts.$inferSelect;
export type InsertPayStubAccount = z.infer<typeof insertPayStubAccountSchema>;
export type PayStubAmendment = typeof payStubAmendments.$inferSelect;
export type InsertPayStubAmendment = z.infer<typeof insertPayStubAmendmentSchema>;
export type PayStubTransaction = typeof payStubTransactions.$inferSelect;
export type InsertPayStubTransaction = z.infer<typeof insertPayStubTransactionSchema>;
export type PayPeriodSchedule = typeof payPeriodSchedules.$inferSelect;
export type InsertPayPeriodSchedule = z.infer<typeof insertPayPeriodScheduleSchema>;
export type EmployeeTitle = typeof employeeTitles.$inferSelect;
export type InsertEmployeeTitle = z.infer<typeof insertEmployeeTitleSchema>;
export type EmployeeGroup = typeof employeeGroups.$inferSelect;
export type InsertEmployeeGroup = z.infer<typeof insertEmployeeGroupSchema>;
export type WageHistory = typeof wageHistory.$inferSelect;
export type InsertWageHistory = z.infer<typeof insertWageHistorySchema>;
export type NewHireDefault = typeof newHireDefaults.$inferSelect;
export type InsertNewHireDefault = z.infer<typeof insertNewHireDefaultsSchema>;
export type PayFormula = typeof payFormulas.$inferSelect;
export type InsertPayFormula = z.infer<typeof insertPayFormulaSchema>;
export type ContributingPayCode = typeof contributingPayCodes.$inferSelect;
export type InsertContributingPayCode = z.infer<typeof insertContributingPayCodeSchema>;
export type ContributingShift = typeof contributingShifts.$inferSelect;
export type InsertContributingShift = z.infer<typeof insertContributingShiftSchema>;
export type RegularTimePolicy = typeof regularTimePolicies.$inferSelect;
export type InsertRegularTimePolicy = z.infer<typeof insertRegularTimePolicySchema>;
export type OvertimePolicy = typeof overtimePolicies.$inferSelect;
export type InsertOvertimePolicy = z.infer<typeof insertOvertimePolicySchema>;
export type PremiumPolicy = typeof premiumPolicies.$inferSelect;
export type InsertPremiumPolicy = z.infer<typeof insertPremiumPolicySchema>;
export type MealPolicy = typeof mealPolicies.$inferSelect;
export type InsertMealPolicy = z.infer<typeof insertMealPolicySchema>;
export type BreakPolicy = typeof breakPolicies.$inferSelect;
export type InsertBreakPolicy = z.infer<typeof insertBreakPolicySchema>;
export type SchedulePolicy = typeof schedulePolicies.$inferSelect;
export type InsertSchedulePolicy = z.infer<typeof insertSchedulePolicySchema>;
export type ExceptionPolicy = typeof exceptionPolicies.$inferSelect;
export type InsertExceptionPolicy = z.infer<typeof insertExceptionPolicySchema>;
export type AccrualPolicy = typeof accrualPolicies.$inferSelect;
export type InsertAccrualPolicy = z.infer<typeof insertAccrualPolicySchema>;
export type AccrualPolicyMilestone = typeof accrualPolicyMilestones.$inferSelect;
export type InsertAccrualPolicyMilestone = z.infer<typeof insertAccrualPolicyMilestoneSchema>;
export type AbsencePolicy = typeof absencePolicies.$inferSelect;
export type InsertAbsencePolicy = z.infer<typeof insertAbsencePolicySchema>;
export type HolidayPolicy = typeof holidayPolicies.$inferSelect;
export type InsertHolidayPolicy = z.infer<typeof insertHolidayPolicySchema>;
export type RoundingPolicy = typeof roundingPolicies.$inferSelect;
export type InsertRoundingPolicy = z.infer<typeof insertRoundingPolicySchema>;
export type LegalEntity = typeof legalEntities.$inferSelect;
export type InsertLegalEntity = z.infer<typeof insertLegalEntitySchema>;
export type CheckTemplate = typeof checkTemplates.$inferSelect;
export type InsertCheckTemplate = z.infer<typeof insertCheckTemplateSchema>;
export type WorkerDocument = typeof workerDocuments.$inferSelect;
export type InsertWorkerDocument = z.infer<typeof insertWorkerDocumentSchema>;

export const kpiGroups = pgTable("kpi_groups", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  name: text("name").notNull(),
  description: text("description"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const qualificationGroups = pgTable("qualification_groups", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  name: text("name").notNull(),
  description: text("description"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const workerLanguages = pgTable("worker_languages", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  workerId: varchar("worker_id").references(() => workers.id),
  language: text("language").notNull(),
  proficiency: text("proficiency").default("basic"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const workerMemberships = pgTable("worker_memberships", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  workerId: varchar("worker_id").references(() => workers.id),
  organization: text("organization").notNull(),
  membershipNumber: text("membership_number"),
  startDate: date("start_date"),
  expirationDate: date("expiration_date"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertKpiGroupSchema = createInsertSchema(kpiGroups).omit({ id: true, createdAt: true });
export const insertQualificationGroupSchema = createInsertSchema(qualificationGroups).omit({ id: true, createdAt: true });
export const insertWorkerLanguageSchema = createInsertSchema(workerLanguages).omit({ id: true, createdAt: true });
export const insertWorkerMembershipSchema = createInsertSchema(workerMemberships).omit({ id: true, createdAt: true });

export type KpiGroup = typeof kpiGroups.$inferSelect;
export type InsertKpiGroup = z.infer<typeof insertKpiGroupSchema>;
export type QualificationGroup = typeof qualificationGroups.$inferSelect;
export type InsertQualificationGroup = z.infer<typeof insertQualificationGroupSchema>;
export type WorkerLanguage = typeof workerLanguages.$inferSelect;
export type InsertWorkerLanguage = z.infer<typeof insertWorkerLanguageSchema>;
export type WorkerMembership = typeof workerMemberships.$inferSelect;
export type InsertWorkerMembership = z.infer<typeof insertWorkerMembershipSchema>;

export const stations = pgTable("stations", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  stationName: text("station_name").notNull(),
  location: text("location"),
  ipRestriction: text("ip_restriction"),
  description: text("description"),
  status: text("status").default("active"),
  requiresSchedule: boolean("requires_schedule").default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

export const secondaryWageGroups = pgTable("secondary_wage_groups", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  name: text("name").notNull(),
  hourlyRate: numeric("hourly_rate").default("0"),
  overtimeRate: numeric("overtime_rate").default("0"),
  description: text("description"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const currencies = pgTable("currencies", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id"),
  currencyCode: text("currency_code").notNull(),
  currencyName: text("currency_name").notNull(),
  symbol: text("symbol").default("$"),
  exchangeRate: numeric("exchange_rate").default("1"),
  isBaseCurrency: boolean("is_base_currency").default(false),
  status: text("status").default("active"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const employeeWageGroups = pgTable("employee_wage_groups", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  workerId: varchar("worker_id").notNull().references(() => workers.id),
  wageGroupId: varchar("wage_group_id").notNull().references(() => secondaryWageGroups.id),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const receipts = pgTable("receipts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  workerId: varchar("worker_id").references(() => workers.id),
  costCenterId: varchar("cost_center_id"),
  jobId: varchar("job_id"),
  vendor: text("vendor"),
  description: text("description"),
  amount: numeric("amount").notNull().default("0"),
  receiptDate: text("receipt_date").notNull(),
  category: text("category").default("general"),
  receiptImagePath: text("receipt_image_path"),
  status: text("status").default("pending"),
  approvedBy: varchar("approved_by"),
  notes: text("notes"),
  includeInJobCost: boolean("include_in_job_cost").default(false),
  checkNumber: text("check_number"),
  paymentMethod: text("payment_method"),
  taxAmount: numeric("tax_amount"),
  subtotal: numeric("subtotal"),
  lineItems: text("line_items"),
  isReimbursement: boolean("is_reimbursement").default(false),
  approvedAt: timestamp("approved_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const shiftOffers = pgTable("shift_offers", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  scheduleId: varchar("schedule_id").notNull().references(() => schedules.id),
  offeredByWorkerId: varchar("offered_by_worker_id").notNull().references(() => workers.id),
  status: text("status").default("open"),
  claimedByWorkerId: varchar("claimed_by_worker_id").references(() => workers.id),
  approvedBy: varchar("approved_by"),
  notes: text("notes"),
  managerNote: text("manager_note"),
  offeredAt: timestamp("offered_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const employeeGroupConfigs = pgTable("employee_group_configs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  groupKey: text("group_key").notNull().unique(),
  label: text("label").notNull(),
  taxForm: text("tax_form").notNull().default("W-2"),
  payrollTaxesWithheld: boolean("payroll_taxes_withheld").notNull().default(true),
  employerTaxesApply: boolean("employer_taxes_apply").notNull().default(true),
  timeTracking: text("time_tracking").notNull().default("required"),
  overtimeEligible: boolean("overtime_eligible").notNull().default(true),
  invoiceWorkflow: boolean("invoice_workflow").notNull().default(false),
  distributions: boolean("distributions").notNull().default(false),
  volunteerEligible: boolean("volunteer_eligible").notNull().default(false),
  payrollEnabled: boolean("payroll_enabled").notNull().default(true),
  yearEndDocType: text("year_end_doc_type").notNull().default("W-2"),
  description: text("description"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertEmployeeGroupConfigSchema = createInsertSchema(employeeGroupConfigs).omit({ id: true, createdAt: true });
export type EmployeeGroupConfig = typeof employeeGroupConfigs.$inferSelect;
export type InsertEmployeeGroupConfig = z.infer<typeof insertEmployeeGroupConfigSchema>;

export const insertStationSchema = createInsertSchema(stations).omit({ id: true, createdAt: true });
export const insertSecondaryWageGroupSchema = createInsertSchema(secondaryWageGroups).omit({ id: true, createdAt: true });
export const insertCurrencySchema = createInsertSchema(currencies).omit({ id: true, createdAt: true });
export const insertEmployeeWageGroupSchema = createInsertSchema(employeeWageGroups).omit({ id: true, createdAt: true });
export const insertReceiptSchema = createInsertSchema(receipts).omit({ id: true, createdAt: true });
export const insertShiftOfferSchema = createInsertSchema(shiftOffers).omit({ id: true, offeredAt: true, updatedAt: true });

export type Station = typeof stations.$inferSelect;
export type InsertStation = z.infer<typeof insertStationSchema>;
export type SecondaryWageGroup = typeof secondaryWageGroups.$inferSelect;
export type InsertSecondaryWageGroup = z.infer<typeof insertSecondaryWageGroupSchema>;
export type Currency = typeof currencies.$inferSelect;
export type InsertCurrency = z.infer<typeof insertCurrencySchema>;
export type EmployeeWageGroup = typeof employeeWageGroups.$inferSelect;
export type InsertEmployeeWageGroup = z.infer<typeof insertEmployeeWageGroupSchema>;
export type Receipt = typeof receipts.$inferSelect;
export type InsertReceipt = z.infer<typeof insertReceiptSchema>;
export type ShiftOffer = typeof shiftOffers.$inferSelect;
export type InsertShiftOffer = z.infer<typeof insertShiftOfferSchema>;

export const savedReports = pgTable("saved_reports", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id"),
  name: varchar("name").notNull(),
  reportType: varchar("report_type").notNull(),
  category: varchar("category").notNull(),
  filters: text("filters"),
  data: text("data"),
  headers: text("headers"),
  rowCount: integer("row_count").default(0),
  createdAt: timestamp("created_at").defaultNow(),
  createdBy: varchar("created_by"),
});

export const insertSavedReportSchema = createInsertSchema(savedReports).omit({ id: true, createdAt: true });
export type SavedReport = typeof savedReports.$inferSelect;
export type InsertSavedReport = z.infer<typeof insertSavedReportSchema>;

// ── Payroll Payment Methods (company-level lookup) ──────────────────────────
export const payrollPaymentMethods = pgTable("payroll_payment_methods", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  code: text("code").notNull(),
  name: text("name").notNull(),
  category: text("category").default("other"),
  isDigitalWallet: boolean("is_digital_wallet").default(false),
  isBankBased: boolean("is_bank_based").default(false),
  requiresReferenceNumber: boolean("requires_reference_number").default(false),
  requiresAccountSelection: boolean("requires_account_selection").default(true),
  active: boolean("active").default(true),
  sortOrder: integer("sort_order").default(0),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertPayrollPaymentMethodSchema = createInsertSchema(payrollPaymentMethods).omit({ id: true, createdAt: true, updatedAt: true });
export type PayrollPaymentMethod = typeof payrollPaymentMethods.$inferSelect;
export type InsertPayrollPaymentMethod = z.infer<typeof insertPayrollPaymentMethodSchema>;

// ── Funding Accounts (company bank/wallet accounts used to fund payroll) ─────
export const fundingAccounts = pgTable("funding_accounts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  accountCode: text("account_code"),
  accountName: text("account_name").notNull(),
  accountType: text("account_type").default("bank_checking"),
  institutionName: text("institution_name"),
  maskedIdentifier: text("masked_identifier"),
  currency: text("currency").default("USD"),
  active: boolean("active").default(true),
  allowForPayroll: boolean("allow_for_payroll").default(true),
  isDefault: boolean("is_default").default(false),
  reconciliationEnabled: boolean("reconciliation_enabled").default(false),
  openingBalance: numeric("opening_balance").default("0"),
  currentBalance: numeric("current_balance"),
  notes: text("notes"),
  remittanceSourceId: varchar("remittance_source_id"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertFundingAccountSchema = createInsertSchema(fundingAccounts).omit({ id: true, createdAt: true, updatedAt: true });
export type FundingAccount = typeof fundingAccounts.$inferSelect;
export type InsertFundingAccount = z.infer<typeof insertFundingAccountSchema>;

// ── Payroll Payment Records (actual disbursement tracking) ───────────────────
export const payrollPaymentRecords = pgTable("payroll_payment_records", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  payrollRunId: varchar("payroll_run_id").references(() => payrollRuns.id),
  payrollItemId: varchar("payroll_item_id").references(() => payrollItems.id),
  workerId: varchar("worker_id").references(() => workers.id),
  payDate: date("pay_date"),
  payPeriodStart: date("pay_period_start"),
  payPeriodEnd: date("pay_period_end"),
  taxYear: integer("tax_year"),
  grossPayAmount: numeric("gross_pay_amount").default("0"),
  taxableWagesAmount: numeric("taxable_wages_amount").default("0"),
  employeeTaxWithheld: numeric("employee_tax_withheld").default("0"),
  employerTaxAmount: numeric("employer_tax_amount").default("0"),
  netPayAmount: numeric("net_pay_amount").default("0"),
  paymentMethodId: varchar("payment_method_id").references(() => payrollPaymentMethods.id),
  fundingAccountId: varchar("funding_account_id").references(() => fundingAccounts.id),
  paymentMethodCode: text("payment_method_code"),
  status: text("status").default("pending"),
  paymentReference: text("payment_reference"),
  externalTransactionId: text("external_transaction_id"),
  checkNumber: text("check_number"),
  memo: text("memo"),
  initiatedAt: timestamp("initiated_at"),
  paidAt: timestamp("paid_at"),
  clearedAt: timestamp("cleared_at"),
  voidedAt: timestamp("voided_at"),
  createdBy: varchar("created_by"),
  updatedBy: varchar("updated_by"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
  stripeOutboundPaymentId: text("stripe_outbound_payment_id"),
  achBatchId: varchar("ach_batch_id"),
  failureCode: text("failure_code"),
  failureReason: text("failure_reason"),
  reversedAt: timestamp("reversed_at"),
  reconciledAt: timestamp("reconciled_at"),
});

export const insertPayrollPaymentRecordSchema = createInsertSchema(payrollPaymentRecords).omit({ id: true, createdAt: true, updatedAt: true });
export type PayrollPaymentRecord = typeof payrollPaymentRecords.$inferSelect;
export type InsertPayrollPaymentRecord = z.infer<typeof insertPayrollPaymentRecordSchema>;

// ── Payroll Payment Audit Logs ────────────────────────────────────────────────
export const payrollPaymentAuditLogs = pgTable("payroll_payment_audit_logs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  payrollRunId: varchar("payroll_run_id").references(() => payrollRuns.id),
  payrollPaymentRecordId: varchar("payroll_payment_record_id"),
  actorId: varchar("actor_id"),
  event: text("event").notNull(),
  previousStatus: text("previous_status"),
  newStatus: text("new_status"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertPayrollPaymentAuditLogSchema = createInsertSchema(payrollPaymentAuditLogs).omit({ id: true, createdAt: true });
export type PayrollPaymentAuditLog = typeof payrollPaymentAuditLogs.$inferSelect;
export type InsertPayrollPaymentAuditLog = z.infer<typeof insertPayrollPaymentAuditLogSchema>;

// ── Time-Off Requests ──────────────────────────────────────────────────────
export const timeOffRequests = pgTable("time_off_requests", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  workerId: varchar("worker_id").notNull().references(() => workers.id),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  requestType: text("request_type").notNull().default("vacation"),
  startDate: date("start_date").notNull(),
  startTime: text("start_time"),
  endDate: date("end_date").notNull(),
  endTime: text("end_time"),
  totalDays: numeric("total_days"),
  reason: text("reason"),
  status: text("status").notNull().default("pending"),
  reviewedBy: varchar("reviewed_by"),
  reviewedAt: timestamp("reviewed_at"),
  reviewNote: text("review_note"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertTimeOffRequestSchema = createInsertSchema(timeOffRequests).omit({ id: true, createdAt: true, reviewedAt: true });
export type TimeOffRequest = typeof timeOffRequests.$inferSelect;
export type InsertTimeOffRequest = z.infer<typeof insertTimeOffRequestSchema>;

// ── Schedule Preferences ───────────────────────────────────────────────────
export const schedulePreferences = pgTable("schedule_preferences", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  workerId: varchar("worker_id").notNull().references(() => workers.id),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  preferenceType: text("preference_type").notNull().default("day_off"),
  dayOfWeek: integer("day_of_week"),
  shiftTime: text("shift_time"),
  preferNotToWork: boolean("prefer_not_to_work").notNull().default(false),
  importance: integer("importance").notNull().default(3),
  note: text("note"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertSchedulePreferenceSchema = createInsertSchema(schedulePreferences).omit({ id: true, createdAt: true });
export type SchedulePreference = typeof schedulePreferences.$inferSelect;
export type InsertSchedulePreference = z.infer<typeof insertSchedulePreferenceSchema>;

// ── Shift Marketplace Listings ────────────────────────────────────────────
export const shiftMarketplaceListings = pgTable("shift_marketplace_listings", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  scheduleId: varchar("schedule_id").notNull().references(() => schedules.id),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  listedByWorkerId: varchar("listed_by_worker_id").notNull().references(() => workers.id),
  listingType: text("listing_type").notNull().default("offer"),
  reason: text("reason"),
  urgency: text("urgency").notNull().default("normal"),
  emergencyCoverage: boolean("emergency_coverage").notNull().default(false),
  employeeAcknowledgedResponsibility: boolean("employee_acknowledged_responsibility").notNull().default(false),
  eligibilityRuleSetId: varchar("eligibility_rule_set_id"),
  status: text("status").notNull().default("open"),
  expiresAt: timestamp("expires_at"),
  filledByWorkerId: varchar("filled_by_worker_id"),
  filledAt: timestamp("filled_at"),
  approvedBy: varchar("approved_by"),
  approvedAt: timestamp("approved_at"),
  withdrawnAt: timestamp("withdrawn_at"),
  withdrawnReason: text("withdrawn_reason"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertShiftMarketplaceListingSchema = createInsertSchema(shiftMarketplaceListings).omit({ id: true, createdAt: true, updatedAt: true, filledAt: true, approvedAt: true, withdrawnAt: true });
export type ShiftMarketplaceListing = typeof shiftMarketplaceListings.$inferSelect;
export type InsertShiftMarketplaceListing = z.infer<typeof insertShiftMarketplaceListingSchema>;

// ── Shift Marketplace Requests ────────────────────────────────────────────
export const shiftMarketplaceRequests = pgTable("shift_marketplace_requests", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  listingId: varchar("listing_id").notNull().references(() => shiftMarketplaceListings.id),
  requestingWorkerId: varchar("requesting_worker_id").notNull().references(() => workers.id),
  requestType: text("request_type").notNull().default("pickup"),
  proposedShiftId: varchar("proposed_shift_id"),
  note: text("note"),
  eligibilitySnapshotJson: text("eligibility_snapshot_json"),
  conflictSnapshotJson: text("conflict_snapshot_json"),
  status: text("status").notNull().default("pending"),
  reviewedBy: varchar("reviewed_by"),
  reviewedAt: timestamp("reviewed_at"),
  reviewNote: text("review_note"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertShiftMarketplaceRequestSchema = createInsertSchema(shiftMarketplaceRequests).omit({ id: true, createdAt: true, updatedAt: true, reviewedAt: true });
export type ShiftMarketplaceRequest = typeof shiftMarketplaceRequests.$inferSelect;
export type InsertShiftMarketplaceRequest = z.infer<typeof insertShiftMarketplaceRequestSchema>;

// ── Eligibility Rule Sets ─────────────────────────────────────────────────
export const eligibilityRuleSets = pgTable("eligibility_rule_sets", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  name: text("name").notNull(),
  description: text("description"),
  requireSameCompany: boolean("require_same_company").notNull().default(true),
  requireSameDepartment: boolean("require_same_department").notNull().default(true),
  requireSameBranch: boolean("require_same_branch").notNull().default(true),
  requireSameEmployeeGroup: boolean("require_same_employee_group").notNull().default(true),
  requireSamePosition: boolean("require_same_position").notNull().default(false),
  requireNoScheduleConflict: boolean("require_no_schedule_conflict").notNull().default(true),
  requireNoLeaveConflict: boolean("require_no_leave_conflict").notNull().default(true),
  requireActiveStatus: boolean("require_active_status").notNull().default(true),
  maxWeeklyHours: numeric("max_weekly_hours"),
  minRestHours: numeric("min_rest_hours"),
  requireCertifications: boolean("require_certifications").notNull().default(false),
  allowOvertimePickup: boolean("allow_overtime_pickup").notNull().default(false),
  isDefault: boolean("is_default").notNull().default(false),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertEligibilityRuleSetSchema = createInsertSchema(eligibilityRuleSets).omit({ id: true, createdAt: true });
export type EligibilityRuleSet = typeof eligibilityRuleSets.$inferSelect;
export type InsertEligibilityRuleSet = z.infer<typeof insertEligibilityRuleSetSchema>;

// ── Schedule Audit Logs ───────────────────────────────────────────────────
export const scheduleAuditLogs = pgTable("schedule_audit_logs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  actorUserId: varchar("actor_user_id"),
  actorWorkerId: varchar("actor_worker_id"),
  actionType: text("action_type").notNull(),
  objectType: text("object_type").notNull(),
  objectId: varchar("object_id"),
  beforeJson: text("before_json"),
  afterJson: text("after_json"),
  metadataJson: text("metadata_json"),
  ipAddress: text("ip_address"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertScheduleAuditLogSchema = createInsertSchema(scheduleAuditLogs).omit({ id: true, createdAt: true });
export type ScheduleAuditLog = typeof scheduleAuditLogs.$inferSelect;
export type InsertScheduleAuditLog = z.infer<typeof insertScheduleAuditLogSchema>;

// ── Notification Preferences ──────────────────────────────────────────────
export const notificationPreferences = pgTable("notification_preferences", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  workerId: varchar("worker_id").notNull().references(() => workers.id),
  eventType: text("event_type").notNull(),
  emailEnabled: boolean("email_enabled").notNull().default(true),
  smsEnabled: boolean("sms_enabled").notNull().default(true),
  inAppEnabled: boolean("in_app_enabled").notNull().default(true),
  pushEnabled: boolean("push_enabled").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertNotificationPreferenceSchema = createInsertSchema(notificationPreferences).omit({ id: true, createdAt: true, updatedAt: true });
export type NotificationPreference = typeof notificationPreferences.$inferSelect;
export type InsertNotificationPreference = z.infer<typeof insertNotificationPreferenceSchema>;

// ── Expense Categories ───────────────────────────────────────────────────
export const expenseCategories = pgTable("expense_categories", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  description: text("description"),
  accountingCode: text("accounting_code"),
  payrollReimbursementCode: text("payroll_reimbursement_code"),
  reimbursableDefault: boolean("reimbursable_default").notNull().default(false),
  receiptRequired: boolean("receipt_required").notNull().default(true),
  preapprovalRequired: boolean("preapproval_required").notNull().default(false),
  projectRequired: boolean("project_required").notNull().default(false),
  costCenterRequired: boolean("cost_center_required").notNull().default(false),
  allowedWorkerGroups: text("allowed_worker_groups"),
  isActive: boolean("is_active").notNull().default(true),
  sortOrder: integer("sort_order").default(0),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertExpenseCategorySchema = createInsertSchema(expenseCategories).omit({ id: true, createdAt: true });
export type ExpenseCategory = typeof expenseCategories.$inferSelect;
export type InsertExpenseCategory = z.infer<typeof insertExpenseCategorySchema>;

// ── Expenses ─────────────────────────────────────────────────────────────
export const expenses = pgTable("expenses", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  submitterId: varchar("submitter_id").notNull().references(() => workers.id),
  categoryId: varchar("category_id"),
  categoryName: text("category_name"),
  expenseDate: text("expense_date").notNull(),
  amount: numeric("amount").notNull(),
  taxAmount: numeric("tax_amount"),
  subtotal: numeric("subtotal"),
  vendor: text("vendor"),
  description: text("description"),
  businessPurpose: text("business_purpose"),
  reimbursementRequested: boolean("reimbursement_requested").notNull().default(false),
  paymentMethodUsed: text("payment_method_used"),
  projectId: varchar("project_id"),
  jobId: varchar("job_id"),
  costCenterId: varchar("cost_center_id"),
  preapprovalStatus: text("preapproval_status"),
  preapprovalReference: text("preapproval_reference"),
  status: text("status").notNull().default("draft"),
  approvedBy: varchar("approved_by"),
  approvedAt: timestamp("approved_at"),
  rejectedBy: varchar("rejected_by"),
  rejectedAt: timestamp("rejected_at"),
  rejectionReason: text("rejection_reason"),
  reimbursementStatus: text("reimbursement_status"),
  payrollRunId: varchar("payroll_run_id"),
  exportStatus: text("export_status").default("pending"),
  exportedAt: timestamp("exported_at"),
  lineItems: text("line_items"),
  aiExtractedJson: text("ai_extracted_json"),
  aiConfidenceScore: numeric("ai_confidence_score"),
  duplicateHash: text("duplicate_hash"),
  recurringTemplateId: varchar("recurring_template_id"),
  notes: text("notes"),
  paymentStatus: text("payment_status").default("unpaid"),
  checkNumber: text("check_number"),
  memo: text("memo"),
  paidByUserId: varchar("paid_by_user_id"),
  paidAt: timestamp("paid_at"),
  payeeName: text("payee_name"),
  payeeAddress: text("payee_address"),
  payeeCityStateZip: text("payee_city_state_zip"),
  relatedInvoiceId: varchar("related_invoice_id"),
  contractorInvoiceId: varchar("contractor_invoice_id"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertExpenseSchema = createInsertSchema(expenses).omit({ id: true, createdAt: true, updatedAt: true });
export type Expense = typeof expenses.$inferSelect;
export type InsertExpense = z.infer<typeof insertExpenseSchema>;

// ── Expense Attachments ──────────────────────────────────────────────────
export const expenseAttachments = pgTable("expense_attachments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  expenseId: varchar("expense_id").notNull(),
  filePath: text("file_path").notNull(),
  fileName: text("file_name"),
  fileType: text("file_type"),
  fileSize: integer("file_size"),
  isReceipt: boolean("is_receipt").notNull().default(true),
  uploadedAt: timestamp("uploaded_at").defaultNow(),
});

export const insertExpenseAttachmentSchema = createInsertSchema(expenseAttachments).omit({ id: true, uploadedAt: true });
export type ExpenseAttachment = typeof expenseAttachments.$inferSelect;
export type InsertExpenseAttachment = z.infer<typeof insertExpenseAttachmentSchema>;

// ── Expense Payments ledger (migration 0017 / Release B2) ────────────────────
// Vendor/expense Cut Check disbursements. The expense's authoritative unpaid
// balance is amount - SUM(non-void expense_payments). The original row is never
// deleted or overwritten — void/reissue append audit + linkage fields.
export const expensePayments = pgTable("expense_payments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  expenseId: varchar("expense_id").notNull().references(() => expenses.id),
  remittanceSourceId: varchar("remittance_source_id").references(() => remittanceSources.id),
  amount: numeric("amount").notNull(),
  paymentMethod: text("payment_method").notNull().default("check"), // check | cash | ach | trade_credit | rent_credit | other (migration 0018)
  status: text("status").notNull().default("completed"), // completed | void
  referenceNumber: text("reference_number"), // check number
  idempotencyKey: text("idempotency_key"),
  idempotencyFingerprint: text("idempotency_fingerprint"),
  issuedAt: timestamp("issued_at").defaultNow(),
  // ── Non-check payment methods + document linkage (migration 0018) ──
  notes: text("notes"), // free-text description; required by the app for trade_credit / rent_credit / other
  paymentDate: timestamp("payment_date"), // effective date the money changed hands (independent of check issuance)
  tradeCompensationId: varchar("trade_compensation_id").references(() => contractorTradeCompensation.id), // one approved FMV trade record
  payeeUserId: varchar("payee_user_id"), // contractor user, when the vendor/payee is a known contractor
  createdByUserId: varchar("created_by_user_id"),
  voidedAt: timestamp("voided_at"),
  voidedByUserId: varchar("voided_by_user_id"),
  voidReason: text("void_reason"),
  reversesPaymentId: varchar("reverses_payment_id"),
  reissuedByPaymentId: varchar("reissued_by_payment_id"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertExpensePaymentSchema = createInsertSchema(expensePayments).omit({ id: true, createdAt: true });
export type ExpensePayment = typeof expensePayments.$inferSelect;
export type InsertExpensePayment = z.infer<typeof insertExpensePaymentSchema>;

// ── Contractor Invoices ──────────────────────────────────────────────────
export const contractorInvoices = pgTable("contractor_invoices", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  contractorId: varchar("contractor_id").notNull().references(() => workers.id),
  invoiceNumber: text("invoice_number"),
  title: text("title"),
  invoiceType: text("invoice_type").default("standard"), // deposit | progress | final | time_and_materials | change_order | standard
  invoiceDate: text("invoice_date").notNull(),
  dueDate: text("due_date"),
  amount: numeric("amount").notNull(),
  taxAmount: numeric("tax_amount"),
  discountAmount: numeric("discount_amount"),
  amountPaid: numeric("amount_paid").default("0"),
  balanceDue: numeric("balance_due"),
  reminderEnabled: boolean("reminder_enabled").default(true),
  lastReminderSentAt: timestamp("last_reminder_sent_at"),
  nextReminderAt: timestamp("next_reminder_at"),
  description: text("description"),
  proposalId: varchar("proposal_id"),
  contractId: varchar("contract_id"),
  proposalReference: text("proposal_reference"),
  projectId: varchar("project_id"),
  jobId: varchar("job_id"),
  costCenterId: varchar("cost_center_id"),
  approvedBudget: numeric("approved_budget"),
  approvedHours: numeric("approved_hours"),
  approvedTerms: text("approved_terms"),
  tradeComponent: text("trade_component"),
  paymentTerms: text("payment_terms"),
  status: text("status").notNull().default("draft"),
  approvedBy: varchar("approved_by"),
  approvedAt: timestamp("approved_at"),
  rejectedBy: varchar("rejected_by"),
  rejectedAt: timestamp("rejected_at"),
  rejectionReason: text("rejection_reason"),
  paidAt: timestamp("paid_at"),
  paidAmount: numeric("paid_amount"),
  paymentReference: text("payment_reference"),
  paymentMethod: text("payment_method"),
  exportStatus: text("export_status").default("pending"),
  exportedAt: timestamp("exported_at"),
  is1099Reportable: boolean("is_1099_reportable").notNull().default(true),
  lineItems: text("line_items"),
  aiExtractedJson: text("ai_extracted_json"),
  aiConfidenceScore: numeric("ai_confidence_score"),
  duplicateHash: text("duplicate_hash"),
  // Set only by the Documenso-completion exactly-once auto-invoice path (never by
  // manual invoice submission, which may legitimately create multiple invoices per
  // contract for deposit/progress/final/change-order billing). Backed by a partial
  // unique index on (company_id, documenso_completion_idempotency_key) — see
  // migrations/0014_contractor_invoice_exactly_once.sql.
  documensoCompletionIdempotencyKey: text("documenso_completion_idempotency_key"),
  notes: text("notes"),
  isArchived: boolean("is_archived").default(false),
  archivedAt: timestamp("archived_at"),
  // ── Branding/template selection (added via migration; mirror DB columns) ──
  templateId: varchar("template_id"),
  brandingId: varchar("branding_id"),
  // ── Void / duplicate workflow (added via migration) ─────────────────────
  voidedAt: timestamp("voided_at"),
  voidedByUserId: varchar("voided_by_user_id"),
  voidReason: text("void_reason"),
  duplicateOfInvoiceId: varchar("duplicate_of_invoice_id"),
  // ── Payment method / client protection fields (added via migration) ──────
  paymentMethodType: text("payment_method_type").default("cash"),
  nonCashPaymentDescription: text("non_cash_payment_description"),
  agreedTradeValue: numeric("agreed_trade_value"),
  rentCreditAmount: numeric("rent_credit_amount"),
  writtenApprovalAttached: boolean("written_approval_attached").default(false),
  disputedAmount: numeric("disputed_amount").default("0"),
  approvedAmount: numeric("approved_amount"),
  withheldAmount: numeric("withheld_amount").default("0"),
  setoffAmount: numeric("setoff_amount").default("0"),
  setoffReason: text("setoff_reason"),
  // ── Archive / document lifecycle (added via migration) ──
  archivedToDocumentsAt: timestamp("archived_to_documents_at"),
  archivedDocumentId: varchar("archived_document_id"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertContractorInvoiceSchema = createInsertSchema(contractorInvoices).omit({ id: true, createdAt: true, updatedAt: true });
export type ContractorInvoice = typeof contractorInvoices.$inferSelect;
export type InsertContractorInvoice = z.infer<typeof insertContractorInvoiceSchema>;

// ── Contractor Invoice Attachments ───────────────────────────────────────
export const contractorInvoiceAttachments = pgTable("contractor_invoice_attachments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  invoiceId: varchar("invoice_id").notNull(),
  filePath: text("file_path").notNull(),
  fileName: text("file_name"),
  fileType: text("file_type"),
  fileSize: integer("file_size"),
  uploadedAt: timestamp("uploaded_at").defaultNow(),
});

export const insertContractorInvoiceAttachmentSchema = createInsertSchema(contractorInvoiceAttachments).omit({ id: true, uploadedAt: true });
export type ContractorInvoiceAttachment = typeof contractorInvoiceAttachments.$inferSelect;
export type InsertContractorInvoiceAttachment = z.infer<typeof insertContractorInvoiceAttachmentSchema>;

// ── Invoice Term Settings (per company) ──────────────────────────────────
export const invoiceTermSettings = pgTable("invoice_term_settings", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().unique().references(() => companies.id),
  allowTradeBarter: boolean("allow_trade_barter").default(false),
  allowRentCredit: boolean("allow_rent_credit").default(false),
  requireWrittenApprovalNonCash: boolean("require_written_approval_non_cash").default(true),
  requireDocumentationBeforePayment: boolean("require_documentation_before_payment").default(true),
  allowSetoffDefectiveWork: boolean("allow_setoff_defective_work").default(true),
  showCaliforniaLateFee: boolean("show_california_late_fee").default(true),
  customPaymentTermsText: text("custom_payment_terms_text"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertInvoiceTermSettingsSchema = createInsertSchema(invoiceTermSettings).omit({ id: true, createdAt: true, updatedAt: true });
export type InvoiceTermSettings = typeof invoiceTermSettings.$inferSelect;
export type InsertInvoiceTermSettings = z.infer<typeof insertInvoiceTermSettingsSchema>;

// ── Contractor Proposals ──────────────────────────────────────────────────
export const contractorProposals = pgTable("contractor_proposals", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  contractorId: varchar("contractor_id").notNull().references(() => workers.id),
  proposalNumber: text("proposal_number"),
  title: text("title"),
  description: text("description"),
  // ── Enhanced proposal fields ──
  scopeOfWork: text("scope_of_work"),
  assumptions: text("assumptions"),
  exclusions: text("exclusions"),
  allowances: text("allowances"),
  materials: text("materials"),
  warrantyNotes: text("warranty_notes"),
  scheduleNotes: text("schedule_notes"),
  internalNotes: text("internal_notes"),
  clientMessage: text("client_message"),
  estimatorName: text("estimator_name"),
  // ── Versioning ──
  version: integer("version").default(1),
  revisionOfId: varchar("revision_of_id"),
  parentProposalId: varchar("parent_proposal_id"),
  isChangeOrder: boolean("is_change_order").default(false),
  // ── Dates ──
  issueDate: text("issue_date").notNull(),
  expirationDate: text("expiration_date"),
  sentAt: timestamp("sent_at"),
  viewedAt: timestamp("viewed_at"),
  declinedAt: timestamp("declined_at"),
  // ── Financials ──
  subtotal: numeric("subtotal"),
  taxAmount: numeric("tax_amount"),
  discountAmount: numeric("discount_amount"),
  amount: numeric("amount"),
  currency: text("currency").default("USD"),
  // ── Terms ──
  paymentTerms: text("payment_terms"),
  changeOrderTerms: text("change_order_terms"),
  notes: text("notes"),
  terms: text("terms"),
  // ── Approval / Signature capture ──
  approvalName: text("approval_name"),
  approvalEmail: text("approval_email"),
  approvalAt: timestamp("approval_at"),
  approvalIp: text("approval_ip"),
  approvalMethod: text("approval_method"),
  approvalNotes: text("approval_notes"),
  // ── AI ──
  aiGeneratedSummary: text("ai_generated_summary"),
  // ── Legacy / status ──
  lineItems: text("line_items"),
  status: text("status").notNull().default("draft"),
  submittedAt: timestamp("submitted_at"),
  reviewedByUserId: varchar("reviewed_by_user_id"),
  reviewedAt: timestamp("reviewed_at"),
  rejectionReason: text("rejection_reason"),
  convertedToInvoiceId: varchar("converted_to_invoice_id"),
  convertedToContractId: varchar("converted_to_contract_id"),
  jobId: varchar("job_id"), // cost-accounting jobs.id (NOT a job-board posting)
  costCenterId: varchar("cost_center_id"),
  // ── Job board award linkage (migration 0029) ──
  jobPostId: varchar("job_post_id"),
  jobBidId: varchar("job_bid_id"),
  // ── Client contact (for emailing the proposal portal link) ──
  clientName: text("client_name"),
  clientEmail: text("client_email"),
  // ── Extended fields (added via migration) ──
  workType: text("work_type"),
  estimatedHours: numeric("estimated_hours"),
  estimatedLaborBudget: numeric("estimated_labor_budget"),
  paymentType: text("payment_type").default("monetary"), // monetary | trade | hybrid
  tradeOffered: text("trade_offered"),
  tradeValue: numeric("trade_value"),
  tradeTerms: text("trade_terms"),
  templateId: varchar("template_id"),
  brandingId: varchar("branding_id"),
  // ── Archive / document lifecycle (added via migration) ──
  archivedToDocumentsAt: timestamp("archived_to_documents_at"),
  archivedDocumentId: varchar("archived_document_id"),
  // ── Proposal lifecycle archive fields (added via migration) ──
  isArchived: boolean("is_archived").default(false),
  archivedAt: timestamp("archived_at"),
  archivedByUserId: varchar("archived_by_user_id"),
  archiveReason: text("archive_reason"),
  restoredAt: timestamp("restored_at"),
  restoredByUserId: varchar("restored_by_user_id"),
  restoreReason: text("restore_reason"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertContractorProposalSchema = createInsertSchema(contractorProposals).omit({ id: true, createdAt: true, updatedAt: true });
export type ContractorProposal = typeof contractorProposals.$inferSelect;
export type InsertContractorProposal = z.infer<typeof insertContractorProposalSchema>;

// ── Proposal Line Items ────────────────────────────────────────────────────
export const proposalLineItems = pgTable("proposal_line_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  proposalId: varchar("proposal_id").notNull(),
  sortOrder: integer("sort_order").default(0),
  category: text("category"),
  name: text("name").notNull(),
  description: text("description"),
  quantity: numeric("quantity").default("1"),
  unit: text("unit"),
  unitPrice: numeric("unit_price").default("0"),
  cost: numeric("cost"),
  markupPercent: numeric("markup_percent"),
  taxable: boolean("taxable").default(false),
  optional: boolean("optional").default(false),
  selected: boolean("selected").default(true),
  lineTotal: numeric("line_total").default("0"),
  aiGenerated: boolean("ai_generated").default(false),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertProposalLineItemSchema = createInsertSchema(proposalLineItems).omit({ id: true, createdAt: true, updatedAt: true });
export type ProposalLineItem = typeof proposalLineItems.$inferSelect;
export type InsertProposalLineItem = z.infer<typeof insertProposalLineItemSchema>;

// ── Proposal Attachments ──────────────────────────────────────────────────
export const proposalAttachments = pgTable("proposal_attachments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  proposalId: varchar("proposal_id").notNull(),
  filePath: text("file_path").notNull(),
  fileName: text("file_name"),
  fileType: text("file_type"),
  fileSize: integer("file_size"),
  attachmentType: text("attachment_type").default("supporting_doc"), // blueprint | site_photo | vendor_quote | supporting_doc | signed_approval | change_order_backup
  aiSummary: text("ai_summary"),
  uploadedByWorkerId: varchar("uploaded_by_worker_id"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertProposalAttachmentSchema = createInsertSchema(proposalAttachments).omit({ id: true, createdAt: true });
export type ProposalAttachment = typeof proposalAttachments.$inferSelect;
export type InsertProposalAttachment = z.infer<typeof insertProposalAttachmentSchema>;

// ── Invoice Attachments ───────────────────────────────────────────────────
export const invoiceAttachments = pgTable("invoice_attachments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  invoiceId: varchar("invoice_id").notNull(),
  filePath: text("file_path").notNull(),
  fileName: text("file_name"),
  fileType: text("file_type"),
  fileSize: integer("file_size"),
  attachmentType: text("attachment_type").default("supporting_doc"), // receipt | timesheet | photo | supporting_doc | signed_approval | other
  uploadedByWorkerId: varchar("uploaded_by_worker_id"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertInvoiceAttachmentSchema = createInsertSchema(invoiceAttachments).omit({ id: true, createdAt: true });
export type InvoiceAttachment = typeof invoiceAttachments.$inferSelect;
export type InsertInvoiceAttachment = z.infer<typeof insertInvoiceAttachmentSchema>;

// ── Proposal Approval Events (audit log) ─────────────────────────────────
export const proposalApprovalEvents = pgTable("proposal_approval_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  proposalId: varchar("proposal_id").notNull(),
  eventType: text("event_type").notNull(), // created | submitted | viewed | approved | declined | revision_requested | superseded | expired | sent
  oldStatus: text("old_status"),
  newStatus: text("new_status"),
  actorUserId: varchar("actor_user_id"),
  actorName: text("actor_name"),
  actorEmail: text("actor_email"),
  notes: text("notes"),
  ipAddress: text("ip_address"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertProposalApprovalEventSchema = createInsertSchema(proposalApprovalEvents).omit({ id: true, createdAt: true });
export type ProposalApprovalEvent = typeof proposalApprovalEvents.$inferSelect;
export type InsertProposalApprovalEvent = z.infer<typeof insertProposalApprovalEventSchema>;

// ── Extended fields for contractor_proposals (added via migration) ────────
// workType, estimatedHours, estimatedLaborBudget, paymentType, tradeOffered,
// tradeValue, tradeTerms, templateId, brandingId are added via ALTER TABLE below
// (Drizzle columns declared in contractorProposals table extension below)

// ── Proposal Versions (immutable snapshots per revision) ──────────────────
export const proposalVersions = pgTable("proposal_versions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  proposalId: varchar("proposal_id").notNull(),
  version: integer("version").notNull(),
  snapshotJson: text("snapshot_json").notNull(), // full JSON snapshot of proposal + line items
  changeNotes: text("change_notes"),
  createdByUserId: varchar("created_by_user_id"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertProposalVersionSchema = createInsertSchema(proposalVersions).omit({ id: true, createdAt: true });
export type ProposalVersion = typeof proposalVersions.$inferSelect;
export type InsertProposalVersion = z.infer<typeof insertProposalVersionSchema>;

// ── Proposal Negotiations (counter-offer records) ─────────────────────────
export const proposalNegotiations = pgTable("proposal_negotiations", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  proposalId: varchar("proposal_id").notNull(),
  initiatedByWorkerId: varchar("initiated_by_worker_id"),
  initiatedByUserId: varchar("initiated_by_user_id"),
  direction: text("direction").notNull().default("company_to_contractor"), // contractor_to_company | company_to_contractor
  status: text("status").notNull().default("pending"), // pending | accepted | rejected | superseded
  proposedAmount: numeric("proposed_amount"),
  proposedTerms: text("proposed_terms"),
  counterNotes: text("counter_notes"),
  respondedAt: timestamp("responded_at"),
  respondedByUserId: varchar("responded_by_user_id"),
  responseNotes: text("response_notes"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertProposalNegotiationSchema = createInsertSchema(proposalNegotiations).omit({ id: true, createdAt: true });
export type ProposalNegotiation = typeof proposalNegotiations.$inferSelect;
export type InsertProposalNegotiation = z.infer<typeof insertProposalNegotiationSchema>;

// ── Contractor Contracts ──────────────────────────────────────────────────
export const contractorContracts = pgTable("contractor_contracts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  contractorId: varchar("contractor_id").notNull().references(() => workers.id),
  proposalId: varchar("proposal_id"),
  contractNumber: text("contract_number"),
  title: text("title").notNull(),
  description: text("description"),
  status: text("status").notNull().default("draft"), // draft | sent | partially_signed | fully_signed | active | completed | terminated | void
  contractType: text("contract_type").default("service"), // service | fixed_price | time_and_materials | retainer | subcontract
  startDate: text("start_date"),
  endDate: text("end_date"),
  totalValue: numeric("total_value"),
  currency: text("currency").default("USD"),
  paymentType: text("payment_type").default("monetary"), // monetary | trade | hybrid
  tradeDetails: text("trade_details"),
  tradeValue: numeric("trade_value"),
  paymentTerms: text("payment_terms"),
  scopeOfWork: text("scope_of_work"),
  specialTerms: text("special_terms"),
  governingLaw: text("governing_law"),
  confidentiality: boolean("confidentiality").default(false),
  nonCompete: boolean("non_compete").default(false),
  bodyHtml: text("body_html"),
  bodyMarkdown: text("body_markdown"),
  signedPdfPath: text("signed_pdf_path"),
  templateId: varchar("template_id"),
  sentAt: timestamp("sent_at"),
  fullySignedAt: timestamp("fully_signed_at"),
  voidedAt: timestamp("voided_at"),
  voidReason: text("void_reason"),
  createdByUserId: varchar("created_by_user_id"),
  // ── Traceability (added via migration) ──
  jobId: varchar("job_id"),
  costCenterId: varchar("cost_center_id"),
  // ── Archive / document lifecycle (added via migration) ──
  archivedToDocumentsAt: timestamp("archived_to_documents_at"),
  archivedDocumentId: varchar("archived_document_id"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertContractorContractSchema = createInsertSchema(contractorContracts).omit({ id: true, createdAt: true, updatedAt: true });
export type ContractorContract = typeof contractorContracts.$inferSelect;
export type InsertContractorContract = z.infer<typeof insertContractorContractSchema>;

// ── Contract Signers ──────────────────────────────────────────────────────
export const contractSigners = pgTable("contract_signers", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  contractId: varchar("contract_id").notNull(),
  signerType: text("signer_type").notNull().default("worker"), // worker | user | external
  workerId: varchar("worker_id"),
  userId: varchar("user_id"),
  name: text("name").notNull(),
  email: text("email"),
  role: text("role").default("contractor"), // contractor | company_rep | witness | notary
  order: integer("order").default(1),
  status: text("status").notNull().default("pending"), // pending | signed | declined | voided
  signedAt: timestamp("signed_at"),
  signatureData: text("signature_data"), // base64 or path
  ipAddress: text("ip_address"),
  reminderSentAt: timestamp("reminder_sent_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertContractSignerSchema = createInsertSchema(contractSigners).omit({ id: true, createdAt: true });
export type ContractSigner = typeof contractSigners.$inferSelect;
export type InsertContractSigner = z.infer<typeof insertContractSignerSchema>;

// ── Contract Versions (immutable signed snapshots) ────────────────────────
export const contractVersions = pgTable("contract_versions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  contractId: varchar("contract_id").notNull(),
  version: integer("version").notNull(),
  snapshotHtml: text("snapshot_html"),
  snapshotJson: text("snapshot_json"),
  pdfPath: text("pdf_path"),
  reason: text("reason"),
  createdByUserId: varchar("created_by_user_id"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertContractVersionSchema = createInsertSchema(contractVersions).omit({ id: true, createdAt: true });
export type ContractVersion = typeof contractVersions.$inferSelect;
export type InsertContractVersion = z.infer<typeof insertContractVersionSchema>;

// ── DAM Documents (Document Asset Management) ─────────────────────────────
export const damDocuments = pgTable("dam_documents", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id"),
  workerId: varchar("worker_id"),
  ownerType: text("owner_type").notNull().default("worker"), // worker | company | platform
  documentType: text("document_type").notNull().default("general"), // proposal | contract | invoice | attachment | template | certificate | insurance | license | general
  title: text("title").notNull(),
  description: text("description"),
  filePath: text("file_path").notNull(),
  fileName: text("file_name"),
  fileType: text("file_type"),
  fileSize: integer("file_size"),
  mimeType: text("mime_type"),
  tags: text("tags"), // comma-separated
  isArchived: boolean("is_archived").default(false),
  isPublic: boolean("is_public").default(false),
  expiresAt: timestamp("expires_at"),
  linkedEntityType: text("linked_entity_type"), // proposal | contract | invoice
  linkedEntityId: varchar("linked_entity_id"),
  uploadedByUserId: varchar("uploaded_by_user_id"),
  status: text("status").notNull().default("active"), // active | pending_review | approved | rejected | superseded | signed | finalized | archived | retention_queued | deleted_by_retention
  legalHold: boolean("legal_hold").notNull().default(false),
  retentionPolicyId: integer("retention_policy_id"),
  versionNumber: integer("version_number").notNull().default(1),
  supersededByDocumentId: varchar("superseded_by_document_id"),
  retentionActionDate: timestamp("retention_action_date"),
  archivedAt: timestamp("archived_at"),
  deletedAt: timestamp("deleted_at"),
  deletedReason: text("deleted_reason"),
  // ── Traceability metadata (added via migration) ──
  proposalId: varchar("proposal_id"),
  contractId: varchar("contract_id"),
  invoiceId: varchar("invoice_id"),
  proposalName: text("proposal_name"),
  jobCode: text("job_code"),
  costCenter: text("cost_center"),
  sourceRecordType: text("source_record_type"),
  sourceRecordId: varchar("source_record_id"),
  generatedAt: timestamp("generated_at"),
  signedAt: timestamp("signed_at"),
  paidAt: timestamp("paid_at"),
  archivedBy: varchar("archived_by"),
  autoArchivePolicyId: varchar("auto_archive_policy_id"),
  // ── Extended DAM metadata (added via migration) ──
  sourceModule: text("source_module"),       // contractor_hub | payroll | hr | reports | onboarding | compliance
  lifecycleStatus: text("lifecycle_status"), // working | generated | finalized | signed | issued | archived | superseded | voided | deleted_soft
  category: text("category"),               // Proposals | Contracts | Invoices | Expenses | Payroll | Tax Documents | Employee Documents | ...
  documentNumber: text("document_number"),
  relatedEmployeeId: varchar("related_employee_id"),
  relatedContractorId: varchar("related_contractor_id"),
  relatedCustomerId: varchar("related_customer_id"),
  relatedVendorId: varchar("related_vendor_id"),
  relatedPayrollRunId: varchar("related_payroll_run_id"),
  finalizedByUserId: varchar("finalized_by_user_id"),
  finalizedAt: timestamp("finalized_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertDamDocumentSchema = createInsertSchema(damDocuments).omit({ id: true, createdAt: true, updatedAt: true });
export type DamDocument = typeof damDocuments.$inferSelect;
export type InsertDamDocument = z.infer<typeof insertDamDocumentSchema>;

// ── DAM Document Access Log ───────────────────────────────────────────────
export const damDocumentAccessLogs = pgTable("dam_document_access_logs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  documentId: varchar("document_id").notNull(),
  accessedByUserId: varchar("accessed_by_user_id"),
  accessedByWorkerId: varchar("accessed_by_worker_id"),
  action: text("action").notNull().default("view"), // view | download | share | print
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertDamDocumentAccessLogSchema = createInsertSchema(damDocumentAccessLogs).omit({ id: true, createdAt: true });
export type DamDocumentAccessLog = typeof damDocumentAccessLogs.$inferSelect;
export type InsertDamDocumentAccessLog = z.infer<typeof insertDamDocumentAccessLogSchema>;

// ── Contractor Templates (proposal/invoice/contract templates) ────────────
export const contractorTemplates = pgTable("contractor_templates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id"),
  templateType: text("template_type").notNull().default("proposal"), // proposal | invoice | contract
  name: text("name").notNull(),
  description: text("description"),
  industry: text("industry"),
  bodyJson: text("body_json"), // JSON template structure
  defaultPaymentTerms: text("default_payment_terms"),
  defaultScopeTemplate: text("default_scope_template"),
  defaultAssumptions: text("default_assumptions"),
  defaultExclusions: text("default_exclusions"),
  defaultWarranty: text("default_warranty"),
  isGlobal: boolean("is_global").default(false), // platform-wide template
  isActive: boolean("is_active").default(true),
  usageCount: integer("usage_count").default(0),
  createdByUserId: varchar("created_by_user_id"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertContractorTemplateSchema = createInsertSchema(contractorTemplates).omit({ id: true, createdAt: true, updatedAt: true });
export type ContractorTemplate = typeof contractorTemplates.$inferSelect;
export type InsertContractorTemplate = z.infer<typeof insertContractorTemplateSchema>;

// ── Contractor Branding (per-contractor brand settings) ───────────────────
export const contractorBranding = pgTable("contractor_branding", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  workerId: varchar("worker_id").notNull().unique(),
  businessName: text("business_name"),
  tagline: text("tagline"),
  logoPath: text("logo_path"),
  primaryColor: text("primary_color").default("#0f766e"),
  secondaryColor: text("secondary_color").default("#64748b"),
  fontFamily: text("font_family").default("Inter"),
  coverNote: text("cover_note"),
  signatureText: text("signature_text"),
  websiteUrl: text("website_url"),
  licenseNumber: text("license_number"),
  insuranceInfo: text("insurance_info"),
  footerText: text("footer_text"),
  showLogo: boolean("show_logo").default(true),
  showLicenseNumber: boolean("show_license_number").default(true),
  // ── Contact / address (added via migration; mirror columns written by POST /api/contractor-branding) ──
  logoUrl: text("logo_url"),
  contactName: text("contact_name"),
  contactEmail: text("contact_email"),
  phone: text("phone"),
  address: text("address"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertContractorBrandingSchema = createInsertSchema(contractorBranding).omit({ id: true, createdAt: true, updatedAt: true });
export type ContractorBranding = typeof contractorBranding.$inferSelect;
export type InsertContractorBranding = z.infer<typeof insertContractorBrandingSchema>;

// ── Contractor In-App Notifications ──────────────────────────────────────
export const contractorNotifications = pgTable("contractor_notifications", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  workerId: varchar("worker_id"),
  userId: varchar("user_id"),
  companyId: varchar("company_id"),
  notificationType: text("notification_type").notNull(), // proposal_approved | proposal_rejected | proposal_revision_requested | contract_signed | invoice_paid | invoice_overdue | reminder | general
  title: text("title").notNull(),
  body: text("body"),
  entityType: text("entity_type"), // proposal | contract | invoice | dam_document
  entityId: varchar("entity_id"),
  isRead: boolean("is_read").default(false),
  readAt: timestamp("read_at"),
  actionUrl: text("action_url"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertContractorNotificationSchema = createInsertSchema(contractorNotifications).omit({ id: true, createdAt: true });
export type ContractorNotification = typeof contractorNotifications.$inferSelect;
export type InsertContractorNotification = z.infer<typeof insertContractorNotificationSchema>;

// ── Contractor Reminders (scheduled follow-ups) ───────────────────────────
export const contractorReminders = pgTable("contractor_reminders", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  workerId: varchar("worker_id"),
  userId: varchar("user_id"),
  companyId: varchar("company_id"),
  entityType: text("entity_type").notNull(), // proposal | contract | invoice | general
  entityId: varchar("entity_id"),
  reminderType: text("reminder_type").notNull().default("follow_up"), // follow_up | payment | expiry | signature | custom
  title: text("title").notNull(),
  notes: text("notes"),
  scheduledAt: timestamp("scheduled_at").notNull(),
  channel: text("channel").default("in_app"), // in_app | email | sms | all
  status: text("status").notNull().default("pending"), // pending | sent | dismissed | completed
  sentAt: timestamp("sent_at"),
  dismissedAt: timestamp("dismissed_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertContractorReminderSchema = createInsertSchema(contractorReminders).omit({ id: true, createdAt: true, updatedAt: true });
export type ContractorReminder = typeof contractorReminders.$inferSelect;
export type InsertContractorReminder = z.infer<typeof insertContractorReminderSchema>;

// ── Contractor Payments (invoice payments) ────────────────────────────────
export const contractorPayments = pgTable("contractor_payments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  invoiceId: varchar("invoice_id").notNull(),
  companyId: varchar("company_id"),
  contractorId: varchar("contractor_id"),
  amount: numeric("amount").notNull(),
  paymentMethod: text("payment_method"),
  paymentProvider: text("payment_provider"),
  externalPaymentId: text("external_payment_id"),
  status: text("status").notNull().default("completed"), // completed | void
  paidAt: timestamp("paid_at").defaultNow(),
  referenceNumber: text("reference_number"),
  notes: text("notes"),
  recordedByUserId: varchar("recorded_by_user_id"),
  // ── Idempotency (migration 0016) — company-scoped partial unique on (company_id, idempotency_key) ──
  idempotencyKey: text("idempotency_key"),
  idempotencyFingerprint: text("idempotency_fingerprint"),
  // ── Void / reversal audit (migration 0016) — the original row is never deleted or overwritten ──
  voidedAt: timestamp("voided_at"),
  voidedByUserId: varchar("voided_by_user_id"),
  voidReason: text("void_reason"),
  // ── Reissue / reversal linkage (migration 0016) ──
  reversesPaymentId: varchar("reverses_payment_id"),
  reissuedByPaymentId: varchar("reissued_by_payment_id"),
  createdAt: timestamp("created_at").defaultNow(),
});


export const contractorTradeCompensation = pgTable("contractor_trade_compensation", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId: varchar("tenant_id"),
  companyId: varchar("company_id").notNull(),
  contractorUserId: varchar("contractor_user_id").notNull(),
  contractorPaymentId: varchar("contractor_payment_id"),
  expensePaymentId: varchar("expense_payment_id"), // mirror of contractorPaymentId for expense/AP trade payments (migration 0018)
  contractorStatementId: varchar("contractor_statement_id"),
  settlementId: varchar("settlement_id"),
  payrollRunId: varchar("payroll_run_id").references(() => payrollRuns.id),
  payrollItemId: varchar("payroll_item_id").references(() => payrollItems.id),
  itemName: text("item_name").notNull(),
  itemSku: text("item_sku"),
  description: text("description"),
  quantity: numeric("quantity").notNull().default("1"),
  unitValue: numeric("unit_value").notNull().default("0"),
  totalValue: numeric("total_value").notNull().default("0"),
  valuationMethod: text("valuation_method").notNull().default("fair_market_value"),
  tradeAgreementId: text("trade_agreement_id"),
  approvedByUserId: varchar("approved_by_user_id"),
  approvedAt: timestamp("approved_at"),
  deliveryStatus: text("delivery_status").notNull().default("pending"),
  deliveryReference: text("delivery_reference"),
  includedIn1099: boolean("included_in_1099").notNull().default(true),
  notes: text("notes"),
  // ── Idempotency (migration 0016) — company-scoped partial unique on (company_id, idempotency_key) ──
  idempotencyKey: text("idempotency_key"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertContractorTradeCompensationSchema = createInsertSchema(contractorTradeCompensation).omit({ id: true, createdAt: true, updatedAt: true });
export type ContractorTradeCompensation = typeof contractorTradeCompensation.$inferSelect;
export type InsertContractorTradeCompensation = z.infer<typeof insertContractorTradeCompensationSchema>;

export const insertContractorPaymentSchema = createInsertSchema(contractorPayments).omit({ id: true, createdAt: true });
export type ContractorPayment = typeof contractorPayments.$inferSelect;
export type InsertContractorPayment = z.infer<typeof insertContractorPaymentSchema>;

// ── Contractor Reminder Logs ──────────────────────────────────────────────
export const contractorReminderLogs = pgTable("contractor_reminder_logs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  entityType: text("entity_type").notNull(), // proposal | invoice
  entityId: varchar("entity_id").notNull(),
  channel: text("channel").notNull(), // email | sms
  recipient: text("recipient"),
  templateKey: text("template_key"),
  subject: text("subject"),
  body: text("body"),
  status: text("status").notNull().default("sent"), // sent | failed | skipped
  sentAt: timestamp("sent_at").defaultNow(),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertContractorReminderLogSchema = createInsertSchema(contractorReminderLogs).omit({ id: true, createdAt: true });
export type ContractorReminderLog = typeof contractorReminderLogs.$inferSelect;
export type InsertContractorReminderLog = z.infer<typeof insertContractorReminderLogSchema>;

// ── Recurring Expense Templates ──────────────────────────────────────────
export const recurringExpenseTemplates = pgTable("recurring_expense_templates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  submitterId: varchar("submitter_id").notNull().references(() => workers.id),
  categoryId: varchar("category_id"),
  categoryName: text("category_name"),
  vendor: text("vendor"),
  description: text("description"),
  amount: numeric("amount").notNull(),
  reimbursementRequested: boolean("reimbursement_requested").notNull().default(false),
  projectId: varchar("project_id"),
  jobId: varchar("job_id"),
  costCenterId: varchar("cost_center_id"),
  frequency: text("frequency").notNull().default("monthly"),
  startDate: text("start_date").notNull(),
  endDate: text("end_date"),
  nextDueDate: text("next_due_date"),
  isActive: boolean("is_active").notNull().default(true),
  lastGeneratedAt: timestamp("last_generated_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertRecurringExpenseTemplateSchema = createInsertSchema(recurringExpenseTemplates).omit({ id: true, createdAt: true });
export type RecurringExpenseTemplate = typeof recurringExpenseTemplates.$inferSelect;
export type InsertRecurringExpenseTemplate = z.infer<typeof insertRecurringExpenseTemplateSchema>;

// ── Expense Approval Actions (immutable audit log) ───────────────────────
export const expenseApprovalActions = pgTable("expense_approval_actions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  objectType: text("object_type").notNull(),
  objectId: varchar("object_id").notNull(),
  actionType: text("action_type").notNull(),
  actorUserId: varchar("actor_user_id"),
  actorWorkerId: varchar("actor_worker_id"),
  companyId: varchar("company_id"),
  previousStatus: text("previous_status"),
  newStatus: text("new_status"),
  notes: text("notes"),
  metadataJson: text("metadata_json"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertExpenseApprovalActionSchema = createInsertSchema(expenseApprovalActions).omit({ id: true, createdAt: true });
export type ExpenseApprovalAction = typeof expenseApprovalActions.$inferSelect;
export type InsertExpenseApprovalAction = z.infer<typeof insertExpenseApprovalActionSchema>;

// ── Payroll Reimbursement Items ──────────────────────────────────────────
export const payrollReimbursementItems = pgTable("payroll_reimbursement_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  expenseId: varchar("expense_id").notNull(),
  payrollRunId: varchar("payroll_run_id"),
  workerId: varchar("worker_id").notNull().references(() => workers.id),
  companyId: varchar("company_id").references(() => companies.id),
  amount: numeric("amount").notNull(),
  isTaxable: boolean("is_taxable").notNull().default(false),
  description: text("description"),
  status: text("status").notNull().default("pending"),
  includedInPayrollAt: timestamp("included_in_payroll_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertPayrollReimbursementItemSchema = createInsertSchema(payrollReimbursementItems).omit({ id: true, createdAt: true });
export type PayrollReimbursementItem = typeof payrollReimbursementItems.$inferSelect;
export type InsertPayrollReimbursementItem = z.infer<typeof insertPayrollReimbursementItemSchema>;

// ── Trial Signups ──────────────────────────────────────────
export const trialSignups = pgTable("trial_signups", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyName: text("company_name").notNull(),
  employeeCount: integer("employee_count"),
  firstName: text("first_name").notNull(),
  lastName: text("last_name").notNull(),
  jobTitle: text("job_title"),
  email: text("email").notNull(),
  phone: text("phone"),
  companyId: varchar("company_id"),
  userId: varchar("user_id"),
  trialStart: timestamp("trial_start").defaultNow(),
  trialEnd: timestamp("trial_end"),
  subscriptionStatus: text("subscription_status").default("trial_active"),
  billingActive: boolean("billing_active").default(false),
  paymentMethodOnFile: boolean("payment_method_on_file").default(false),
  termsAcceptedAt: timestamp("terms_accepted_at"),
  termsVersion: text("terms_version").default("1.0"),
  privacyVersion: text("privacy_version").default("1.0"),
  signupIp: text("signup_ip"),
  canceledAt: timestamp("canceled_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertTrialSignupSchema = createInsertSchema(trialSignups).omit({ id: true, createdAt: true });
export type TrialSignup = typeof trialSignups.$inferSelect;
export type InsertTrialSignup = z.infer<typeof insertTrialSignupSchema>;

// ── Analytics Events ──────────────────────────────────────────
export const analyticsEvents = pgTable("analytics_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  eventName: text("event_name").notNull(),
  userId: varchar("user_id"),
  companyId: varchar("company_id"),
  pageSource: text("page_source"),
  metadata: text("metadata"),
  sessionId: text("session_id"),
  ipAddress: text("ip_address"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertAnalyticsEventSchema = createInsertSchema(analyticsEvents).omit({ id: true, createdAt: true });
export type AnalyticsEvent = typeof analyticsEvents.$inferSelect;
export type InsertAnalyticsEvent = z.infer<typeof insertAnalyticsEventSchema>;

// ── Onboarding Progress ──────────────────────────────────────────
export const onboardingProgress = pgTable("onboarding_progress", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull(),
  userId: varchar("user_id").notNull(),
  stepCompanyDetails: boolean("step_company_details").default(false),
  stepFirstEmployee: boolean("step_first_employee").default(false),
  stepPaySchedule: boolean("step_pay_schedule").default(false),
  stepPayrollConfig: boolean("step_payroll_config").default(false),
  stepTimeClock: boolean("step_time_clock").default(false),
  stepPayrollPreview: boolean("step_payroll_preview").default(false),
  stepBankConnected: boolean("step_bank_connected").default(false),
  onboardingWizardCompleted: boolean("onboarding_wizard_completed").default(false),
  businessType: text("business_type"),
  employeeCount: integer("employee_count"),
  completedAt: timestamp("completed_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertOnboardingProgressSchema = createInsertSchema(onboardingProgress).omit({ id: true, createdAt: true });
export type OnboardingProgress = typeof onboardingProgress.$inferSelect;
export type InsertOnboardingProgress = z.infer<typeof insertOnboardingProgressSchema>;

// ── Customers ──────────────────────────────────────────
export const customers = pgTable("customers", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  customerType: text("customer_type").default("customer"),
  customerName: text("customer_name").notNull(),
  businessName: text("business_name"),
  email: text("email"),
  phone: text("phone"),
  billingContactName: text("billing_contact_name"),
  billingEmail: text("billing_email"),
  billingAddress: text("billing_address"),
  billingCity: text("billing_city"),
  billingState: text("billing_state"),
  billingZip: text("billing_zip"),
  billingCountry: text("billing_country"),
  taxId: text("tax_id"),
  defaultPaymentTerms: text("default_payment_terms").default("net_30"),
  notes: text("notes"),
  status: text("status").default("active"),
  createdBy: varchar("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertCustomerSchema = createInsertSchema(customers).omit({ id: true, createdAt: true, updatedAt: true });
export type Customer = typeof customers.$inferSelect;
export type InsertCustomer = z.infer<typeof insertCustomerSchema>;

// ── Invoice Templates ──────────────────────────────────────────
export const invoiceTemplates = pgTable("invoice_templates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  name: text("name").notNull(),
  description: text("description"),
  layoutKey: text("layout_key").notNull().default("modern_clean"),
  logoUrl: text("logo_url"),
  brandColor: text("brand_color").default("#0d9488"),
  headerText: text("header_text"),
  footerText: text("footer_text"),
  paymentInstructions: text("payment_instructions"),
  termsAndConditions: text("terms_and_conditions"),
  isDefault: boolean("is_default").default(false),
  isSystem: boolean("is_system").default(false),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertInvoiceTemplateSchema = createInsertSchema(invoiceTemplates).omit({ id: true, createdAt: true, updatedAt: true });
export type InvoiceTemplate = typeof invoiceTemplates.$inferSelect;
export type InsertInvoiceTemplate = z.infer<typeof insertInvoiceTemplateSchema>;

// ── Invoices ──────────────────────────────────────────
export const invoices = pgTable("invoices", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  customerId: varchar("customer_id").references(() => customers.id),
  templateId: varchar("template_id").references(() => invoiceTemplates.id),
  invoiceNumber: text("invoice_number").notNull(),
  status: text("status").notNull().default("draft"),
  issueDate: date("issue_date").notNull(),
  dueDate: date("due_date").notNull(),
  subtotal: numeric("subtotal").default("0"),
  taxRate: numeric("tax_rate").default("0"),
  taxAmount: numeric("tax_amount").default("0"),
  discountAmount: numeric("discount_amount").default("0"),
  discountType: text("discount_type").default("fixed"),
  totalAmount: numeric("total_amount").default("0"),
  amountPaid: numeric("amount_paid").default("0"),
  amountDue: numeric("amount_due").default("0"),
  currency: text("currency").default("USD"),
  notes: text("notes"),
  internalNotes: text("internal_notes"),
  paymentTerms: text("payment_terms").default("net_30"),
  recurringBillingId: varchar("recurring_billing_id"),
  sentAt: timestamp("sent_at"),
  viewedAt: timestamp("viewed_at"),
  paidAt: timestamp("paid_at"),
  voidedAt: timestamp("voided_at"),
  templateStyle: text("template_style").default("modern_clean"),
  reminderEnabled: boolean("reminder_enabled").default(false),
  reminderFrequencyDays: integer("reminder_frequency_days").default(7),
  lastReminderSentAt: timestamp("last_reminder_sent_at"),
  nextReminderAt: timestamp("next_reminder_at"),
  createdBy: varchar("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertInvoiceSchema = createInsertSchema(invoices).omit({ id: true, createdAt: true, updatedAt: true });
export type Invoice = typeof invoices.$inferSelect;
export type InsertInvoice = z.infer<typeof insertInvoiceSchema>;

// ── Invoice Line Items ──────────────────────────────────────────
export const invoiceLineItems = pgTable("invoice_line_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  invoiceId: varchar("invoice_id").notNull().references(() => invoices.id),
  description: text("description").notNull(),
  quantity: numeric("quantity").default("1"),
  unitPrice: numeric("unit_price").default("0"),
  amount: numeric("amount").default("0"),
  taxable: boolean("taxable").default(true),
  sortOrder: integer("sort_order").default(0),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertInvoiceLineItemSchema = createInsertSchema(invoiceLineItems).omit({ id: true, createdAt: true });
export type InvoiceLineItem = typeof invoiceLineItems.$inferSelect;
export type InsertInvoiceLineItem = z.infer<typeof insertInvoiceLineItemSchema>;

// ── Payments ──────────────────────────────────────────
export const payments = pgTable("payments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  invoiceId: varchar("invoice_id").references(() => invoices.id),
  customerId: varchar("customer_id").references(() => customers.id),
  paymentMethod: text("payment_method").notNull(),
  amount: numeric("amount").notNull(),
  processorFee: numeric("processor_fee").default("0"),
  netAmount: numeric("net_amount").default("0"),
  paymentFeeCharged: numeric("payment_fee_charged").default("0"),
  baseAmount: numeric("base_amount").default("0"),
  feeAmount: numeric("fee_amount").default("0"),
  totalCharged: numeric("total_charged").default("0"),
  processorTransactionId: text("processor_transaction_id"),
  stripePaymentIntentId: text("stripe_payment_intent_id"),
  stripeCustomerId: text("stripe_customer_id"),
  status: text("status").notNull().default("pending"),
  paidAt: timestamp("paid_at"),
  failedAt: timestamp("failed_at"),
  failureReason: text("failure_reason"),
  receiptUrl: text("receipt_url"),
  notes: text("notes"),
  mandateAccepted: boolean("mandate_accepted").default(false),
  createdBy: varchar("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertPaymentSchema = createInsertSchema(payments).omit({ id: true, createdAt: true, updatedAt: true });
export type Payment = typeof payments.$inferSelect;
export type InsertPayment = z.infer<typeof insertPaymentSchema>;

// ── Payment Method Configurations ──────────────────────────────────
export const paymentMethodConfigs = pgTable("payment_method_configs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  methodType: text("method_type").notNull(),
  displayName: text("display_name").notNull(),
  description: text("description"),
  feeType: text("fee_type").notNull().default("percentage"),
  feePercent: numeric("fee_percent").default("0"),
  feeFlat: numeric("fee_flat").default("0"),
  feeCap: numeric("fee_cap"),
  isEnabled: boolean("is_enabled").default(true),
  isRecommended: boolean("is_recommended").default(false),
  feePassedToCustomer: boolean("fee_passed_to_customer").default(true),
  processingTime: text("processing_time"),
  sortOrder: integer("sort_order").default(0),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertPaymentMethodConfigSchema = createInsertSchema(paymentMethodConfigs).omit({ id: true, createdAt: true });
export type PaymentMethodConfig = typeof paymentMethodConfigs.$inferSelect;
export type InsertPaymentMethodConfig = z.infer<typeof insertPaymentMethodConfigSchema>;

// ── Saved Payment Methods ──────────────────────────────────────────
export const savedPaymentMethods = pgTable("saved_payment_methods", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  customerId: varchar("customer_id").notNull().references(() => customers.id),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  methodType: text("method_type").notNull(),
  last4: text("last_4"),
  brand: text("brand"),
  bankName: text("bank_name"),
  expiryMonth: integer("expiry_month"),
  expiryYear: integer("expiry_year"),
  processorToken: text("processor_token"),
  isDefault: boolean("is_default").default(false),
  isAutoPay: boolean("is_auto_pay").default(false),
  status: text("status").default("active"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertSavedPaymentMethodSchema = createInsertSchema(savedPaymentMethods).omit({ id: true, createdAt: true, updatedAt: true });
export type SavedPaymentMethod = typeof savedPaymentMethods.$inferSelect;
export type InsertSavedPaymentMethod = z.infer<typeof insertSavedPaymentMethodSchema>;

// ── Recurring Billing Profiles ──────────────────────────────────────────
export const recurringBillingProfiles = pgTable("recurring_billing_profiles", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  customerId: varchar("customer_id").notNull().references(() => customers.id),
  templateId: varchar("template_id").references(() => invoiceTemplates.id),
  name: text("name").notNull(),
  frequency: text("frequency").notNull().default("monthly"),
  customIntervalDays: integer("custom_interval_days"),
  amount: numeric("amount").notNull(),
  currency: text("currency").default("USD"),
  lineItems: text("line_items"),
  taxRate: numeric("tax_rate").default("0"),
  startDate: date("start_date").notNull(),
  endDate: date("end_date"),
  nextInvoiceDate: date("next_invoice_date"),
  trialEndDate: date("trial_end_date"),
  autoPayEnabled: boolean("auto_pay_enabled").default(false),
  retryOnFailure: boolean("retry_on_failure").default(true),
  maxRetries: integer("max_retries").default(3),
  status: text("status").notNull().default("active"),
  canceledAt: timestamp("canceled_at"),
  notes: text("notes"),
  // Invoice date & due date settings
  dueDays: integer("due_days").default(30),
  // Notification settings
  notifyEmail: boolean("notify_email").default(true),
  notifySms: boolean("notify_sms").default(false),
  notifyDaysBefore: integer("notify_days_before").default(7),
  reminderFrequencyDays: integer("reminder_frequency_days").default(0),
  createdBy: varchar("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertRecurringBillingProfileSchema = createInsertSchema(recurringBillingProfiles).omit({ id: true, createdAt: true, updatedAt: true });
export type RecurringBillingProfile = typeof recurringBillingProfiles.$inferSelect;
export type InsertRecurringBillingProfile = z.infer<typeof insertRecurringBillingProfileSchema>;

// ── Document Folders ──────────────────────────────────────────
export const documentFolders = pgTable("document_folders", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  name: text("name").notNull(),
  parentId: varchar("parent_id"),
  category: text("category"),
  color: text("color"),
  sortOrder: integer("sort_order").default(0),
  createdBy: varchar("created_by"),
  legalHold: boolean("legal_hold").default(false),
  retentionPolicyId: varchar("retention_policy_id"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertDocumentFolderSchema = createInsertSchema(documentFolders).omit({ id: true, createdAt: true });
export type DocumentFolder = typeof documentFolders.$inferSelect;
export type InsertDocumentFolder = z.infer<typeof insertDocumentFolderSchema>;

// ── Documents ──────────────────────────────────────────
export const documents = pgTable("documents", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  folderId: varchar("folder_id").references(() => documentFolders.id),
  title: text("title").notNull(),
  description: text("description"),
  fileName: text("file_name").notNull(),
  fileUrl: text("file_url").notNull(),
  fileSize: integer("file_size"),
  mimeType: text("mime_type"),
  tags: text("tags"),
  category: text("category"),
  status: text("status").default("active"),
  isTemplate: boolean("is_template").default(false),
  templateMergeTags: text("template_merge_tags"),
  expiresAt: timestamp("expires_at"),
  assignedToWorkerId: varchar("assigned_to_worker_id"),
  assignedToCustomerId: varchar("assigned_to_customer_id"),
  currentVersionId: varchar("current_version_id"),
  accessLevel: text("access_level").default("company"),
  classification: text("classification").default("internal"),
  documentType: text("document_type"),
  department: text("department"),
  owner: text("owner"),
  effectiveDate: timestamp("effective_date"),
  retentionPolicyId: varchar("retention_policy_id"),
  dispositionDate: timestamp("disposition_date"),
  dispositionStatus: text("disposition_status"),
  legalHold: boolean("legal_hold").default(false),
  documensoDocumentId: text("documenso_document_id"),
  documensoTemplateId: text("documenso_template_id"),
  documensoStatus: text("documenso_status"),
  documensoSigningUrl: text("documenso_signing_url"),
  documensoCompletedPdfUrl: text("documenso_completed_pdf_url"),
  documensoAuditUrl: text("documenso_audit_url"),
  sentForSignatureAt: timestamp("sent_for_signature_at"),
  signedAt: timestamp("signed_at"),
  signingProvider: text("signing_provider").default("documenso"),
  signatureRequired: boolean("signature_required").default(false),
  signatureStatus: text("signature_status").default("draft"),
  createdBy: varchar("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertDocumentSchema = createInsertSchema(documents).omit({ id: true, createdAt: true, updatedAt: true });
export type Document = typeof documents.$inferSelect;
export type InsertDocument = z.infer<typeof insertDocumentSchema>;

// ── Document Versions ──────────────────────────────────────────
export const documentVersions = pgTable("document_versions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  documentId: varchar("document_id").notNull().references(() => documents.id),
  versionNumber: integer("version_number").notNull().default(1),
  fileName: text("file_name").notNull(),
  fileUrl: text("file_url").notNull(),
  fileSize: integer("file_size"),
  sha256: text("sha256").notNull(),
  changeNote: text("change_note"),
  uploadedBy: varchar("uploaded_by"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertDocumentVersionSchema = createInsertSchema(documentVersions).omit({ id: true, createdAt: true });
export type DocumentVersion = typeof documentVersions.$inferSelect;
export type InsertDocumentVersion = z.infer<typeof insertDocumentVersionSchema>;

// ── Document Signature Requests ──────────────────────────────────────────
export const documentSignatureRequests = pgTable("document_signature_requests", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  documentId: varchar("document_id").notNull().references(() => documents.id),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  provider: text("provider"),
  providerObjectId: text("provider_object_id"),
  documensoDocumentId: text("documenso_document_id"),
  documensoTemplateId: text("documenso_template_id"),
  documensoStatus: text("documenso_status"),
  documensoSigningUrl: text("documenso_signing_url"),
  documensoCompletedPdfUrl: text("documenso_completed_pdf_url"),
  documensoAuditUrl: text("documenso_audit_url"),
  signingProvider: text("signing_provider").default("documenso"),
  signatureRequired: boolean("signature_required").default(false),
  signatureStatus: text("signature_status").default("draft"),
  status: text("status").notNull().default("draft"),
  sentAt: timestamp("sent_at"),
  sentForSignatureAt: timestamp("sent_for_signature_at"),
  signedAt: timestamp("signed_at"),
  completedAt: timestamp("completed_at"),
  expiresAt: timestamp("expires_at"),
  message: text("message"),
  createdBy: varchar("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertDocumentSignatureRequestSchema = createInsertSchema(documentSignatureRequests).omit({ id: true, createdAt: true, updatedAt: true });
export type DocumentSignatureRequest = typeof documentSignatureRequests.$inferSelect;
export type InsertDocumentSignatureRequest = z.infer<typeof insertDocumentSignatureRequestSchema>;

// ── Document Signers ──────────────────────────────────────────
export const documentSigners = pgTable("document_signers", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  signatureRequestId: varchar("signature_request_id").notNull().references(() => documentSignatureRequests.id),
  signerName: text("signer_name").notNull(),
  signerEmail: text("signer_email").notNull(),
  status: text("status").notNull().default("pending"),
  routingOrder: integer("routing_order").default(1),
  signedAt: timestamp("signed_at"),
  ipAddress: text("ip_address"),
  signatureData: text("signature_data"),
  sortOrder: integer("sort_order").default(0),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertDocumentSignerSchema = createInsertSchema(documentSigners).omit({ id: true, createdAt: true });
export type DocumentSigner = typeof documentSigners.$inferSelect;
export type InsertDocumentSigner = z.infer<typeof insertDocumentSignerSchema>;

// ── Signature Packages ──────────────────────────────────────────
export const signaturePackages = pgTable("signature_packages", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  signatureRequestId: varchar("signature_request_id").references(() => documentSignatureRequests.id),
  provider: text("provider").notNull(),
  providerEnvelopeId: text("provider_envelope_id"),
  status: text("status").notNull().default("created"),
  documentIds: text("document_ids"),
  subject: text("subject"),
  message: text("message"),
  metadata: text("metadata"),
  sentAt: timestamp("sent_at"),
  completedAt: timestamp("completed_at"),
  expiresAt: timestamp("expires_at"),
  createdBy: varchar("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertSignaturePackageSchema = createInsertSchema(signaturePackages).omit({ id: true, createdAt: true, updatedAt: true });
export type SignaturePackage = typeof signaturePackages.$inferSelect;
export type InsertSignaturePackage = z.infer<typeof insertSignaturePackageSchema>;

// ── Webhook Events ──────────────────────────────────────────
export const webhookEvents = pgTable("webhook_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  provider: text("provider").notNull(),
  eventType: text("event_type").notNull(),
  providerEventId: text("provider_event_id"),
  envelopeId: text("envelope_id"),
  payload: text("payload"),
  status: text("status").notNull().default("received"),
  processedAt: timestamp("processed_at"),
  error: text("error"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertWebhookEventSchema = createInsertSchema(webhookEvents).omit({ id: true, createdAt: true });
export type WebhookEvent = typeof webhookEvents.$inferSelect;
export type InsertWebhookEvent = z.infer<typeof insertWebhookEventSchema>;

// ── Document Audit Log ──────────────────────────────────────────
export const documentAuditLogs = pgTable("document_audit_logs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  documentId: varchar("document_id").references(() => documents.id, { onDelete: "set null" }),
  signatureRequestId: varchar("signature_request_id"),
  companyId: varchar("company_id").notNull(),
  action: text("action").notNull(),
  actorName: text("actor_name"),
  actorEmail: text("actor_email"),
  actorId: varchar("actor_id"),
  ipAddress: text("ip_address"),
  details: text("details"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertDocumentAuditLogSchema = createInsertSchema(documentAuditLogs).omit({ id: true, createdAt: true });
export type DocumentAuditLog = typeof documentAuditLogs.$inferSelect;
export type InsertDocumentAuditLog = z.infer<typeof insertDocumentAuditLogSchema>;

// ── Automation Rules ──────────────────────────────────────────
export const automationRules = pgTable("automation_rules", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  name: text("name").notNull(),
  description: text("description"),
  triggerType: text("trigger_type").notNull(),
  triggerConfig: text("trigger_config"),
  actionType: text("action_type").notNull(),
  actionConfig: text("action_config"),
  isEnabled: boolean("is_enabled").default(true),
  isSystem: boolean("is_system").default(false),
  category: text("category"),
  lastTriggeredAt: timestamp("last_triggered_at"),
  triggerCount: integer("trigger_count").default(0),
  createdBy: varchar("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertAutomationRuleSchema = createInsertSchema(automationRules).omit({ id: true, createdAt: true, updatedAt: true });
export type AutomationRule = typeof automationRules.$inferSelect;
export type InsertAutomationRule = z.infer<typeof insertAutomationRuleSchema>;

// ── Automation Events ──────────────────────────────────────────
export const automationEvents = pgTable("automation_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  ruleId: varchar("rule_id").notNull().references(() => automationRules.id),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  triggerType: text("trigger_type").notNull(),
  actionType: text("action_type").notNull(),
  status: text("status").notNull().default("completed"),
  triggerData: text("trigger_data"),
  actionResult: text("action_result"),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertAutomationEventSchema = createInsertSchema(automationEvents).omit({ id: true, createdAt: true });
export type AutomationEvent = typeof automationEvents.$inferSelect;
export type InsertAutomationEvent = z.infer<typeof insertAutomationEventSchema>;

// ── Notifications ──────────────────────────────────────────
export const notifications = pgTable("notifications", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  userId: varchar("user_id"),
  workerId: varchar("worker_id"),
  customerId: varchar("customer_id"),
  type: text("type").notNull(),
  title: text("title").notNull(),
  message: text("message"),
  actionUrl: text("action_url"),
  isRead: boolean("is_read").default(false),
  readAt: timestamp("read_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertNotificationSchema = createInsertSchema(notifications).omit({ id: true, createdAt: true });
export type Notification = typeof notifications.$inferSelect;
export type InsertNotification = z.infer<typeof insertNotificationSchema>;

// ── AI App Doctor ──────────────────────────────────────────
export const appDoctorReports = pgTable("app_doctor_reports", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  userId: varchar("user_id"),
  source: text("source").notNull().default("runtime"),
  severity: text("severity").notNull().default("medium"),
  status: text("status").notNull().default("open"),
  title: text("title").notNull(),
  errorMessage: text("error_message").notNull(),
  stackTrace: text("stack_trace"),
  route: text("route"),
  contextJson: text("context_json"),
  fingerprint: text("fingerprint"),
  occurrenceCount: integer("occurrence_count").notNull().default(1),
  aiSummary: text("ai_summary"),
  aiRootCause: text("ai_root_cause"),
  aiSuggestedFix: text("ai_suggested_fix"),
  aiPatch: text("ai_patch"),
  recommendedFiles: text("recommended_files"),
  riskLevel: text("risk_level"),
  prUrl: text("pr_url"),
  // Enhanced classification (added via migration)
  issueCategory: text("issue_category"), // api_routing|permission_403|database_migration|frontend_render|document_pdf|payroll_calculation|deployment|port_process|twilio_sms|documenso_signature|other
  severityClass: text("severity_class"), // minor|medium|major
  requiredApproverRole: text("required_approver_role"), // admin|global_admin
  testPlan: text("test_plan"),
  rollbackPlan: text("rollback_plan"),
  // ── Revalidation / refresh / archive (migration 0023) ──────────────────────
  // Additive. `companies.subscription_status`-style enforcement is not involved.
  lastSeenAt: timestamp("last_seen_at"),               // last observed reproducing
  lastRevalidatedAt: timestamp("last_revalidated_at"), // last revalidation pass
  revalidationStatus: text("revalidation_status"),     // reproduced | not_reproduced | inconclusive
  revalidationEvidence: text("revalidation_evidence"), // JSON evidence bundle
  archivedAt: timestamp("archived_at"),                // active window = archived_at IS NULL
  archivedByUserId: varchar("archived_by_user_id"),
  archivedReason: text("archived_reason"),             // no_longer_reproduces | manual | ...
  aiLastError: text("ai_last_error"),                  // AI-outage state, tracked SEPARATELY from validity
  aiLastErrorAt: timestamp("ai_last_error_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertAppDoctorReportSchema = createInsertSchema(appDoctorReports).omit({ id: true, createdAt: true, updatedAt: true });
export type AppDoctorReport = typeof appDoctorReports.$inferSelect;
export type InsertAppDoctorReport = z.infer<typeof insertAppDoctorReportSchema>;

// ── App Doctor Repair Tickets ────────────────────────────────────────────────
// Tracks repair proposals that have gone through the approval workflow.
export const appDoctorRepairTickets = pgTable("app_doctor_repair_tickets", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  reportId: varchar("report_id"),
  companyId: varchar("company_id"),
  status: text("status").notNull().default("pending_approval"), // draft|pending_approval|approved|rejected|pr_created|merged
  severityClass: text("severity_class").notNull().default("medium"), // minor|medium|major
  requiredApproverRole: text("required_approver_role").notNull().default("admin"), // admin|global_admin
  proposedPatch: text("proposed_patch"),
  affectedFiles: text("affected_files"), // JSON array
  testPlan: text("test_plan"),
  rollbackPlan: text("rollback_plan"),
  approvedByUserId: varchar("approved_by_user_id"),
  approvedAt: timestamp("approved_at"),
  rejectedByUserId: varchar("rejected_by_user_id"),
  rejectedReason: text("rejected_reason"),
  prUrl: text("pr_url"),
  branchName: text("branch_name"),
  prNumber: integer("pr_number"),
  createdByUserId: varchar("created_by_user_id"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertAppDoctorRepairTicketSchema = createInsertSchema(appDoctorRepairTickets).omit({ id: true, createdAt: true, updatedAt: true });
export type AppDoctorRepairTicket = typeof appDoctorRepairTickets.$inferSelect;
export type InsertAppDoctorRepairTicket = z.infer<typeof insertAppDoctorRepairTicketSchema>;

// ── Background job health (migration 0054) ─────────────────────────────────
// One row per scheduled background job, written by server/workers/job-health.ts.
export const backgroundJobHealth = pgTable("background_job_health", {
  jobName: text("job_name").primaryKey(),
  intervalMs: bigint("interval_ms", { mode: "number" }),
  lastStartedAt: timestamp("last_started_at"),
  lastFinishedAt: timestamp("last_finished_at"),
  lastSuccessAt: timestamp("last_success_at"),
  lastError: text("last_error"),
  lastErrorAt: timestamp("last_error_at"),
  lastDurationMs: integer("last_duration_ms"),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  totalRuns: integer("total_runs").notNull().default(0),
  totalFailures: integer("total_failures").notNull().default(0),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
export type BackgroundJobHealth = typeof backgroundJobHealth.$inferSelect;

// ── Portal Access Tokens ──────────────────────────────────────────
export const portalAccessTokens = pgTable("portal_access_tokens", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  customerId: varchar("customer_id").references(() => customers.id),
  invoiceId: varchar("invoice_id").references(() => invoices.id),
  documentId: varchar("document_id").references(() => documents.id),
  signatureRequestId: varchar("signature_request_id"),
  packetId: varchar("packet_id"),
  workerId: varchar("worker_id"),
  token: text("token").notNull(),
  tokenType: text("token_type").notNull(),
  expiresAt: timestamp("expires_at"),
  usedAt: timestamp("used_at"),
  isRevoked: boolean("is_revoked").default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

// ── Document ACLs ──────────────────────────────────────────
export const documentAcls = pgTable("document_acls", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  documentId: varchar("document_id"),
  folderId: varchar("folder_id"),
  principalType: text("principal_type").notNull(),
  principalId: varchar("principal_id").notNull(),
  permission: text("permission").notNull(),
  inherited: boolean("inherited").default(false),
  createdBy: varchar("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertDocumentAclSchema = createInsertSchema(documentAcls).omit({ id: true, createdAt: true });
export type DocumentAcl = typeof documentAcls.$inferSelect;
export type InsertDocumentAcl = z.infer<typeof insertDocumentAclSchema>;

// ── Document Retention Policies ──────────────────────────────────────────
export const legalBasisEnum = pgEnum("legal_basis", ["legal_obligation", "legitimate_interest", "contract", "consent"]);

export const documentRetentionPolicies = pgTable("document_retention_policies", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  name: text("name").notNull(),
  description: text("description"),
  documentType: text("document_type"),
  retentionYears: integer("retention_years"),
  retentionMonths: integer("retention_months"),
  retentionRule: text("retention_rule"),
  dispositionAction: text("disposition_action").default("archive"),
  isActive: boolean("is_active").default(true),
  /** GDPR/SOC 2 — legal basis for retaining this category of document */
  legalBasis: text("legal_basis"),
  /** Free-text description of the purpose for retaining this document type */
  purposeDescription: text("purpose_description"),
  createdBy: varchar("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertDocumentRetentionPolicySchema = createInsertSchema(documentRetentionPolicies).omit({ id: true, createdAt: true, updatedAt: true });
export type DocumentRetentionPolicy = typeof documentRetentionPolicies.$inferSelect;
export type InsertDocumentRetentionPolicy = z.infer<typeof insertDocumentRetentionPolicySchema>;

// ── Tenant Data Retention Policies (contractor workflow) ─────────────────────
export const tenantDataRetentionPolicies = pgTable("tenant_data_retention_policies", {
  id: serial("id").primaryKey(),
  tenantId: varchar("tenant_id").notNull().references(() => companies.id),
  policyName: text("policy_name").notNull().default("Default Retention Policy"),

  draftProposalRetentionDays: integer("draft_proposal_retention_days").notNull().default(365),
  rejectedProposalRetentionDays: integer("rejected_proposal_retention_days").notNull().default(365),
  draftContractRetentionDays: integer("draft_contract_retention_days").notNull().default(365),
  rejectedContractRetentionDays: integer("rejected_contract_retention_days").notNull().default(365),
  draftInvoiceRetentionDays: integer("draft_invoice_retention_days").notNull().default(365),
  rejectedInvoiceRetentionDays: integer("rejected_invoice_retention_days").notNull().default(365),

  finalBusinessDocumentRetentionDays: integer("final_business_document_retention_days"),
  auditLogRetentionDays: integer("audit_log_retention_days"),

  autoArchiveEnabled: boolean("auto_archive_enabled").notNull().default(true),
  autoDeleteEnabled: boolean("auto_delete_enabled").notNull().default(false),

  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertTenantDataRetentionPolicySchema = createInsertSchema(tenantDataRetentionPolicies).omit({ id: true, createdAt: true, updatedAt: true });
export type TenantDataRetentionPolicy = typeof tenantDataRetentionPolicies.$inferSelect;
export type InsertTenantDataRetentionPolicy = z.infer<typeof insertTenantDataRetentionPolicySchema>;

// ── Onboarding Packets ──────────────────────────────────────────
export const onboardingPackets = pgTable("onboarding_packets", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  workerId: varchar("worker_id").notNull(),
  templateName: text("template_name").notNull(),
  status: text("status").notNull().default("pending"),
  assignedBy: varchar("assigned_by"),
  startedAt: timestamp("started_at"),
  completedAt: timestamp("completed_at"),
  dueDate: timestamp("due_date"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertOnboardingPacketSchema = createInsertSchema(onboardingPackets).omit({ id: true, createdAt: true, updatedAt: true });
export type OnboardingPacket = typeof onboardingPackets.$inferSelect;
export type InsertOnboardingPacket = z.infer<typeof insertOnboardingPacketSchema>;

// ── Onboarding Packet Steps ──────────────────────────────────────────
export const onboardingPacketSteps = pgTable("onboarding_packet_steps", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  packetId: varchar("packet_id").notNull().references(() => onboardingPackets.id),
  stepName: text("step_name").notNull(),
  stepType: text("step_type").notNull(),
  description: text("description"),
  sortOrder: integer("sort_order").default(0),
  status: text("status").notNull().default("pending"),
  assignedTo: varchar("assigned_to"),
  documentId: varchar("document_id"),
  completedAt: timestamp("completed_at"),
  completedBy: varchar("completed_by"),
  notes: text("notes"),
  taskType: text("task_type").default("manual"),
  dependenciesJson: text("dependencies_json"),
  docType: text("doc_type"),
  docStatus: text("doc_status").default("pending"),
  required: boolean("required").default(true),
  signaturePackageId: varchar("signature_package_id"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertOnboardingPacketStepSchema = createInsertSchema(onboardingPacketSteps).omit({ id: true, createdAt: true });
export type OnboardingPacketStep = typeof onboardingPacketSteps.$inferSelect;
export type InsertOnboardingPacketStep = z.infer<typeof insertOnboardingPacketStepSchema>;

// ── Invoice Approval Workflows ──────────────────────────────────────────
export const invoiceApprovalWorkflows = pgTable("invoice_approval_workflows", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  documentId: varchar("document_id"),
  vendorName: text("vendor_name"),
  invoiceNumber: text("invoice_number"),
  invoiceDate: timestamp("invoice_date"),
  totalAmount: text("total_amount"),
  extractedData: text("extracted_data"),
  status: text("status").notNull().default("received"),
  currentApproverId: varchar("current_approver_id"),
  approvalChain: text("approval_chain"),
  submittedBy: varchar("submitted_by"),
  approvedAt: timestamp("approved_at"),
  approvedBy: varchar("approved_by"),
  paidAt: timestamp("paid_at"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertInvoiceApprovalWorkflowSchema = createInsertSchema(invoiceApprovalWorkflows).omit({ id: true, createdAt: true, updatedAt: true });
export type InvoiceApprovalWorkflow = typeof invoiceApprovalWorkflows.$inferSelect;
export type InsertInvoiceApprovalWorkflow = z.infer<typeof insertInvoiceApprovalWorkflowSchema>;

// ── Deals (Pipeline) ──────────────────────────────────────────
export const deals = pgTable("deals", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  customerId: varchar("customer_id").notNull().references(() => customers.id),
  title: text("title").notNull(),
  description: text("description"),
  stage: text("stage").notNull().default("lead"),
  productName: text("product_name"),
  value: numeric("value").default("0"),
  currency: text("currency").default("USD"),
  assignedTo: varchar("assigned_to"),
  expectedCloseDate: date("expected_close_date"),
  closedAt: timestamp("closed_at"),
  lostReason: text("lost_reason"),
  notes: text("notes"),
  createdBy: varchar("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertDealSchema = createInsertSchema(deals).omit({ id: true, createdAt: true, updatedAt: true });
export type Deal = typeof deals.$inferSelect;
export type InsertDeal = z.infer<typeof insertDealSchema>;

// ── Onboarding Templates ──────────────────────────────────────────
export const onboardingTemplates = pgTable("onboarding_templates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  name: text("name").notNull(),
  description: text("description"),
  productName: text("product_name"),
  isActive: boolean("is_active").default(true),
  createdBy: varchar("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertOnboardingTemplateSchema = createInsertSchema(onboardingTemplates).omit({ id: true, createdAt: true, updatedAt: true });
export type OnboardingTemplate = typeof onboardingTemplates.$inferSelect;
export type InsertOnboardingTemplate = z.infer<typeof insertOnboardingTemplateSchema>;

// ── Onboarding Template Tasks ──────────────────────────────────────────
export const onboardingTemplateTasks = pgTable("onboarding_template_tasks", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  templateId: varchar("template_id").notNull().references(() => onboardingTemplates.id),
  title: text("title").notNull(),
  description: text("description"),
  category: text("category"),
  sortOrder: integer("sort_order").default(0),
  isMandatory: boolean("is_mandatory").default(true),
  estimatedMinutes: integer("estimated_minutes"),
  resourceUrl: text("resource_url"),
  resourceType: text("resource_type"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertOnboardingTemplateTaskSchema = createInsertSchema(onboardingTemplateTasks).omit({ id: true, createdAt: true });
export type OnboardingTemplateTask = typeof onboardingTemplateTasks.$inferSelect;
export type InsertOnboardingTemplateTask = z.infer<typeof insertOnboardingTemplateTaskSchema>;

// ── Customer Onboarding Projects ──────────────────────────────────────────
export const customerOnboardingProjects = pgTable("customer_onboarding_projects", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  customerId: varchar("customer_id").notNull().references(() => customers.id),
  dealId: varchar("deal_id").references(() => deals.id),
  templateId: varchar("template_id").references(() => onboardingTemplates.id),
  productName: text("product_name"),
  title: text("title").notNull(),
  status: text("status").notNull().default("not_started"),
  progressPercentage: integer("progress_percentage").default(0),
  assignedTo: varchar("assigned_to"),
  startDate: date("start_date"),
  targetCompletionDate: date("target_completion_date"),
  completedAt: timestamp("completed_at"),
  notes: text("notes"),
  createdBy: varchar("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertCustomerOnboardingProjectSchema = createInsertSchema(customerOnboardingProjects).omit({ id: true, createdAt: true, updatedAt: true });
export type CustomerOnboardingProject = typeof customerOnboardingProjects.$inferSelect;
export type InsertCustomerOnboardingProject = z.infer<typeof insertCustomerOnboardingProjectSchema>;

// ── Onboarding Tasks ──────────────────────────────────────────
export const onboardingTasks = pgTable("onboarding_tasks", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  projectId: varchar("project_id").notNull().references(() => customerOnboardingProjects.id),
  templateTaskId: varchar("template_task_id").references(() => onboardingTemplateTasks.id),
  title: text("title").notNull(),
  description: text("description"),
  category: text("category"),
  sortOrder: integer("sort_order").default(0),
  status: text("status").notNull().default("pending"),
  isMandatory: boolean("is_mandatory").default(true),
  assignedTo: varchar("assigned_to"),
  dueDate: date("due_date"),
  completedAt: timestamp("completed_at"),
  completedBy: varchar("completed_by"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertOnboardingTaskSchema = createInsertSchema(onboardingTasks).omit({ id: true, createdAt: true, updatedAt: true });
export type OnboardingTask = typeof onboardingTasks.$inferSelect;
export type InsertOnboardingTask = z.infer<typeof insertOnboardingTaskSchema>;

// ── Onboarding Documents ──────────────────────────────────────────
export const onboardingDocuments = pgTable("onboarding_documents", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  projectId: varchar("project_id").references(() => customerOnboardingProjects.id),
  templateId: varchar("template_id").references(() => onboardingTemplates.id),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  title: text("title").notNull(),
  description: text("description"),
  documentType: text("document_type").notNull().default("document"),
  url: text("url"),
  fileSize: integer("file_size"),
  sortOrder: integer("sort_order").default(0),
  createdBy: varchar("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertOnboardingDocumentSchema = createInsertSchema(onboardingDocuments).omit({ id: true, createdAt: true, updatedAt: true });
export type OnboardingDocument = typeof onboardingDocuments.$inferSelect;
export type InsertOnboardingDocument = z.infer<typeof insertOnboardingDocumentSchema>;

// ── Engagement Events ──────────────────────────────────────────
export const engagementEvents = pgTable("engagement_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  customerId: varchar("customer_id").notNull().references(() => customers.id),
  projectId: varchar("project_id").references(() => customerOnboardingProjects.id),
  eventType: text("event_type").notNull(),
  eventSource: text("event_source").notNull().default("internal"),
  productName: text("product_name"),
  metadata: text("metadata"),
  description: text("description"),
  occurredAt: timestamp("occurred_at").defaultNow(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertEngagementEventSchema = createInsertSchema(engagementEvents).omit({ id: true, createdAt: true });
export type EngagementEvent = typeof engagementEvents.$inferSelect;
export type InsertEngagementEvent = z.infer<typeof insertEngagementEventSchema>;

// ── Product API Keys ──────────────────────────────────────────
export const productApiKeys = pgTable("product_api_keys", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  productName: text("product_name").notNull(),
  /** Raw key — cleared after Phase 3A migration for pk_* keys; preserved for JSON-encoded e-sign configs */
  apiKey: text("api_key"),
  /** SHA-256 hash of the raw pk_* key — used for webhook auth lookups (Phase 3A) */
  keyHash: text("key_hash"),
  /** First 8 chars of the key for safe display, e.g. pk_abcde1 (Phase 3A) */
  keyPrefix: varchar("key_prefix", { length: 16 }),
  /** Display version of the key, e.g. pk_abcde1...wxyz (Phase 3A) */
  maskedKey: text("masked_key"),
  /** Set when key is revoked; null = still active (Phase 3A) */
  revokedAt: timestamp("revoked_at"),
  label: text("label"),
  isActive: boolean("is_active").default(true),
  lastUsedAt: timestamp("last_used_at"),
  createdBy: varchar("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertProductApiKeySchema = createInsertSchema(productApiKeys).omit({ id: true, createdAt: true });
export type ProductApiKey = typeof productApiKeys.$inferSelect;
export type InsertProductApiKey = z.infer<typeof insertProductApiKeySchema>;

// ── Device Tokens (Push Notifications) ──────────────────────────────────
export const deviceTokens = pgTable("device_tokens", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id),
  token: text("token").notNull(),
  platform: text("platform").notNull().default("web"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertDeviceTokenSchema = createInsertSchema(deviceTokens).omit({ id: true, createdAt: true, updatedAt: true });
export type DeviceToken = typeof deviceTokens.$inferSelect;
export type InsertDeviceToken = z.infer<typeof insertDeviceTokenSchema>;

// ── Company Webhook Config ──────────────────────────────────────────
export const companyWebhookConfigs = pgTable("company_webhook_configs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  webhookUrl: text("webhook_url").notNull(),
  hmacSecret: text("hmac_secret").notNull(),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertCompanyWebhookConfigSchema = createInsertSchema(companyWebhookConfigs).omit({ id: true, createdAt: true, updatedAt: true });
export type CompanyWebhookConfig = typeof companyWebhookConfigs.$inferSelect;
export type InsertCompanyWebhookConfig = z.infer<typeof insertCompanyWebhookConfigSchema>;

// ── Integration Events ──────────────────────────────────────────
export const integrationEvents = pgTable("integration_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  eventType: text("event_type").notNull(),
  payload: text("payload"),
  status: text("status").notNull().default("pending"),
  destinationUrl: text("destination_url"),
  attempts: integer("attempts").default(0),
  lastAttemptAt: timestamp("last_attempt_at"),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertIntegrationEventSchema = createInsertSchema(integrationEvents).omit({ id: true, createdAt: true });
export type IntegrationEvent = typeof integrationEvents.$inferSelect;
export type InsertIntegrationEvent = z.infer<typeof insertIntegrationEventSchema>;

// ── License Requests ────────────────────────────────────────────
export const licenseRequests = pgTable("license_requests", {
  id: serial("id").primaryKey(),
  firstName: text("first_name"),
  lastName: text("last_name"),
  email: text("email").notNull(),
  phone: text("phone"),
  company: text("company"),
  employees: text("employees"),
  interest: text("interest"),
  message: text("message"),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  sourcePage: text("source_page"),
  status: text("status").notNull().default("pending"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertLicenseRequestSchema = createInsertSchema(licenseRequests).omit({ id: true, createdAt: true });
export type LicenseRequest = typeof licenseRequests.$inferSelect;
export type InsertLicenseRequest = z.infer<typeof insertLicenseRequestSchema>;

// ── Staff Messages ──────────────────────────────────────────────────────────
export const staffMessages = pgTable("staff_messages", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id),
  senderId: varchar("sender_id").references(() => workers.id),
  senderName: text("sender_name"),                      // persisted display name; populated at send time
  senderUserId: varchar("sender_user_id"),              // user account id for senderless (admin) senders
  subject: text("subject").notNull(),
  body: text("body").notNull(),
  scope: text("scope").notNull().default("one"),        // 'one' | 'company' | 'sitewide'
  recipientWorkerId: varchar("recipient_worker_id").references(() => workers.id),
  deliveryChannel: text("delivery_channel").notNull().default("app"),  // 'app' | 'email' | 'sms' | 'both'
  parentMessageId: varchar("parent_message_id"),        // set on replies
  isReply: boolean("is_reply").default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertStaffMessageSchema = createInsertSchema(staffMessages).omit({ id: true, createdAt: true });
export type StaffMessage = typeof staffMessages.$inferSelect;
export type InsertStaffMessage = z.infer<typeof insertStaffMessageSchema>;

// ── Staff Message Recipients ────────────────────────────────────────────────
export const staffMessageRecipients = pgTable("staff_message_recipients", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  messageId: varchar("message_id").notNull().references(() => staffMessages.id),
  workerId: varchar("worker_id").notNull().references(() => workers.id),
  readAt: timestamp("read_at"),
  deliveredAt: timestamp("delivered_at").defaultNow(),
});

export const insertStaffMessageRecipientSchema = createInsertSchema(staffMessageRecipients).omit({ id: true });
export type StaffMessageRecipient = typeof staffMessageRecipients.$inferSelect;
export type InsertStaffMessageRecipient = z.infer<typeof insertStaffMessageRecipientSchema>;

// ── System Documents ─────────────────────────────────────────────────────────
export const systemDocuments = pgTable("system_documents", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  title: text("title").notNull(),
  version: text("version").notNull().default("1.0"),
  category: text("category").notNull().default("General"),
  fileUrl: text("file_url"),
  description: text("description"),
  effectiveDate: date("effective_date"),
  changeLog: text("change_log"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertSystemDocumentSchema = createInsertSchema(systemDocuments).omit({ id: true, createdAt: true, updatedAt: true });
export type SystemDocument = typeof systemDocuments.$inferSelect;
export type InsertSystemDocument = z.infer<typeof insertSystemDocumentSchema>;

// ── Trade / Non-Cash Compensation ──────────────────────────────────────────
export const tradeTransactions = pgTable("trade_transactions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull(),
  title: text("title").notNull(),
  transactionType: text("transaction_type").notNull().default("services"), // goods | services | mixed
  counterpartyType: text("counterparty_type").notNull().default("manual"), // contractor | vendor | customer | manual
  counterpartyId: varchar("counterparty_id"),
  counterpartyName: text("counterparty_name").notNull(),
  description: text("description"),
  fairMarketValue: numeric("fair_market_value", { precision: 12, scale: 2 }).notNull().default("0"),
  currency: text("currency").notNull().default("USD"),
  status: text("status").notNull().default("draft"), // draft | pending_review | approved | rejected | completed | cancelled
  isReportable: boolean("is_reportable").notNull().default(false),
  taxYear: integer("tax_year"),
  reportingNotes: text("reporting_notes"),
  reviewedBy: varchar("reviewed_by"),
  reviewedAt: timestamp("reviewed_at"),
  reviewNotes: text("review_notes"),
  createdBy: varchar("created_by").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});
export const insertTradeTransactionSchema = createInsertSchema(tradeTransactions).omit({ id: true, createdAt: true, updatedAt: true });
export type TradeTransaction = typeof tradeTransactions.$inferSelect;
export type InsertTradeTransaction = z.infer<typeof insertTradeTransactionSchema>;

export const tradeTransactionItems = pgTable("trade_transaction_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tradeTransactionId: varchar("trade_transaction_id").notNull(),
  description: text("description").notNull(),
  itemType: text("item_type").notNull().default("services"), // goods | services | other
  direction: text("direction").notNull().default("given"), // given | received
  fairMarketValue: numeric("fair_market_value", { precision: 12, scale: 2 }).notNull().default("0"),
  quantity: numeric("quantity", { precision: 10, scale: 4 }).notNull().default("1"),
  unit: text("unit"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
});
export const insertTradeTransactionItemSchema = createInsertSchema(tradeTransactionItems).omit({ id: true, createdAt: true });
export type TradeTransactionItem = typeof tradeTransactionItems.$inferSelect;
export type InsertTradeTransactionItem = z.infer<typeof insertTradeTransactionItemSchema>;

export const tradeAttachments = pgTable("trade_attachments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tradeTransactionId: varchar("trade_transaction_id").notNull(),
  fileName: text("file_name").notNull(),
  fileUrl: text("file_url").notNull(),
  fileSize: integer("file_size"),
  mimeType: text("mime_type"),
  uploadedBy: varchar("uploaded_by").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});
export const insertTradeAttachmentSchema = createInsertSchema(tradeAttachments).omit({ id: true, createdAt: true });
export type TradeAttachment = typeof tradeAttachments.$inferSelect;
export type InsertTradeAttachment = z.infer<typeof insertTradeAttachmentSchema>;

export const tradeAuditLogs = pgTable("trade_audit_logs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tradeTransactionId: varchar("trade_transaction_id").notNull(),
  companyId: varchar("company_id").notNull(),
  userId: varchar("user_id").notNull(),
  action: text("action").notNull(), // created | updated | submitted | approved | rejected | completed | cancelled | attachment_added
  oldStatus: text("old_status"),
  newStatus: text("new_status"),
  note: text("note"),
  metadata: text("metadata"),
  createdAt: timestamp("created_at").defaultNow(),
});
export const insertTradeAuditLogSchema = createInsertSchema(tradeAuditLogs).omit({ id: true, createdAt: true });
export type TradeAuditLog = typeof tradeAuditLogs.$inferSelect;
export type InsertTradeAuditLog = z.infer<typeof insertTradeAuditLogSchema>;

// ── Contractor Documents (W-9, contractor agreement, insurance, etc.) ─────
//
// Canonical store for a contractor's compliance documents, surfaced in the
// contractor profile (Trade Compensation → Contractors). Independent
// contractors are `workers` rows with worker_type = 'contractor'; the same
// worker's ad-hoc profile documents also live in `worker_documents` (shared
// by every worker type). `documentType` is kept as free text for forward
// compatibility, but new writes normalize to CONTRACTOR_DOCUMENT_TYPES.
export const CONTRACTOR_DOCUMENT_TYPES = [
  "w9",
  "contractor_agreement",
  "amendment",
  "insurance_certificate",
  "license_certification",
  "invoice_support",
  "other",
] as const;
export type ContractorDocumentType = (typeof CONTRACTOR_DOCUMENT_TYPES)[number];

/** Coerce an arbitrary/legacy document-type string to a canonical contractor type. */
export function normalizeContractorDocumentType(raw: string | null | undefined): ContractorDocumentType {
  const s = (raw || "").trim().toLowerCase();
  if ((CONTRACTOR_DOCUMENT_TYPES as readonly string[]).includes(s)) return s as ContractorDocumentType;
  if (/\bw-?9\b/.test(s)) return "w9";
  if (/(contractor|independent).*agreement|agreement.*(contractor|independent)|contractor_agreement/.test(s)) return "contractor_agreement";
  if (/amendment|addend/.test(s)) return "amendment";
  if (/insurance|certificate of insurance|\bcoi\b/.test(s)) return "insurance_certificate";
  if (/licen[sc]e|certification|permit/.test(s)) return "license_certification";
  if (/invoice|receipt|supporting doc/.test(s)) return "invoice_support";
  return "other";
}

/**
 * Classify a `worker_documents` row (free-text type + name) as a specific
 * contractor-compliance document, or null when it is just a generic worker
 * document that should NOT surface in the contractor compliance view.
 * Deliberately conservative — only rows unambiguously identifiable as
 * contractor compliance are unified into the contractor profile.
 */
export function classifyContractorComplianceDoc(
  rawType: string | null | undefined,
  rawName: string | null | undefined,
): ContractorDocumentType | null {
  const hay = `${rawType || ""} ${rawName || ""}`.toLowerCase();
  if (/\bw-?9\b/.test(hay)) return "w9";
  if (/(contractor|independent contractor).*agreement|contractor_agreement/.test(hay)) return "contractor_agreement";
  if (/contractor.*amendment|agreement amendment/.test(hay)) return "amendment";
  if (/insurance|certificate of insurance|\bcoi\b/.test(hay)) return "insurance_certificate";
  if (/contractor licen[sc]e|licen[sc]e\/cert|certification/.test(hay)) return "license_certification";
  return null;
}

export const contractorDocuments = pgTable("contractor_documents", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull(),
  workerId: varchar("worker_id").notNull(),
  documentType: text("document_type").notNull().default("w9"), // CONTRACTOR_DOCUMENT_TYPES
  fileName: text("file_name").notNull(),
  fileUrl: text("file_url").notNull(),
  fileSize: integer("file_size"),
  mimeType: text("mime_type"),
  notes: text("notes"),
  uploadedBy: varchar("uploaded_by").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});
export const insertContractorDocumentSchema = createInsertSchema(contractorDocuments).omit({ id: true, createdAt: true });
export type ContractorDocument = typeof contractorDocuments.$inferSelect;
export type InsertContractorDocument = z.infer<typeof insertContractorDocumentSchema>;

/**
 * A contractor compliance document as surfaced in the contractor profile.
 * `source` records which table the canonical record lives in — a
 * `worker_document` entry is an existing profile document classified as
 * contractor compliance and shown here without copying the binary.
 */
export type ContractorComplianceDocument = ContractorDocument & {
  source: "contractor_document" | "worker_document";
};

// ── Authorization Audit Log ────────────────────────────────────────────────
export const authorizationAuditLog = pgTable("authorization_audit_log", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  actorUserId: varchar("actor_user_id").notNull(),
  targetUserId: varchar("target_user_id"),
  targetRoleId: varchar("target_role_id"),
  targetResource: text("target_resource"),
  changeType: text("change_type").notNull(),
  beforeValue: text("before_value"),
  afterValue: text("after_value"),
  note: text("note"),
  companyId: varchar("company_id"),
  tenantId: varchar("tenant_id"),
  createdAt: timestamp("created_at").defaultNow(),
});

/** Who may sign contractor agreements for a company. Rows are kept after revocation (audit). Created at server startup. */
export const companySigningAuthority = pgTable("company_signing_authority", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  userId: varchar("user_id").notNull(),
  grantedByUserId: varchar("granted_by_user_id").notNull(),
  grantedAt: timestamp("granted_at").notNull().default(sql`(NOW() AT TIME ZONE 'UTC')`),
  grantReason: text("grant_reason").notNull(),
  revokedByUserId: varchar("revoked_by_user_id"),
  revokedAt: timestamp("revoked_at"),
  revokeReason: text("revoke_reason"),
}, (t) => [uniqueIndex("uq_csa_active").on(t.companyId, t.userId).where(sql`${t.revokedAt} IS NULL`)]);

export const insertAuthorizationAuditLogSchema = createInsertSchema(authorizationAuditLog).omit({ id: true, createdAt: true });
export type AuthorizationAuditLog = typeof authorizationAuditLog.$inferSelect;
export type InsertAuthorizationAuditLog = z.infer<typeof insertAuthorizationAuditLogSchema>;

// ── Contractor 1099 Summaries ─────────────────────────────────────────────
export const contractor1099Summaries = pgTable("contractor_1099_summaries", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull(),
  workerId: varchar("worker_id").notNull(),
  taxYear: integer("tax_year").notNull(),
  cashTotal: numeric("cash_total", { precision: 12, scale: 2 }).notNull().default("0"),
  tradeTotal: numeric("trade_total", { precision: 12, scale: 2 }).notNull().default("0"),
  totalCompensation: numeric("total_compensation", { precision: 12, scale: 2 }).notNull().default("0"),
  meetsThreshold: boolean("meets_threshold").notNull().default(false),
  threshold: numeric("threshold", { precision: 12, scale: 2 }).notNull().default("600"),
  missingW9: boolean("missing_w9").notNull().default(true),
  status: text("status").notNull().default("draft"), // draft | ready | filed
  filedAt: timestamp("filed_at"),
  notes: text("notes"),
  lastCalculatedAt: timestamp("last_calculated_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});
export const insertContractor1099SummarySchema = createInsertSchema(contractor1099Summaries).omit({ id: true, createdAt: true, updatedAt: true });
export type Contractor1099Summary = typeof contractor1099Summaries.$inferSelect;
export type InsertContractor1099Summary = z.infer<typeof insertContractor1099SummarySchema>;

// ── Org Hierarchy Extensions ──────────────────────────────────────────────────

export const locations = pgTable("locations", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  legalEntityId: varchar("legal_entity_id").references(() => legalEntities.id),
  name: text("name").notNull(),
  code: text("code"),
  address: text("address"),
  city: text("city"),
  state: text("state"),
  zip: text("zip"),
  country: text("country").default("US"),
  phone: text("phone"),
  timezone: text("timezone").default("America/Los_Angeles"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const teams = pgTable("teams", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  departmentId: varchar("department_id").references(() => departments.id),
  locationId: varchar("location_id").references(() => locations.id),
  name: text("name").notNull(),
  description: text("description"),
  leadWorkerId: varchar("lead_worker_id"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const employeeManagerRelations = pgTable("employee_manager_relations", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  employeeId: varchar("employee_id").notNull().references(() => workers.id),
  managerId: varchar("manager_id").notNull().references(() => workers.id),
  relationshipType: text("relationship_type").notNull().default("primary"),
  effectiveDate: date("effective_date"),
  endDate: date("end_date"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

// ── Permission Schema ─────────────────────────────────────────────────────────

export const permissionScopeEnum = pgEnum("permission_scope", [
  "self",
  "direct_reports",
  "department",
  "location",
  "legal_entity",
  "entire_tenant",
]);

export const platformModules = pgTable("platform_modules", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  description: text("description"),
  isEnabled: boolean("is_enabled").default(true),
  isCoreModule: boolean("is_core_module").default(false),
  displayOrder: integer("display_order").default(0),
  createdAt: timestamp("created_at").defaultNow(),
});

export const permissionGroups = pgTable("permission_groups", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  moduleId: varchar("module_id").references(() => platformModules.id),
  name: text("name").notNull().unique(),
  description: text("description"),
  module: text("module").notNull(),
  displayOrder: integer("display_order").default(0),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const permissions = pgTable("permissions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  permissionGroupId: varchar("permission_group_id").notNull().references(() => permissionGroups.id),
  moduleId: varchar("module_id").references(() => platformModules.id),
  name: text("name").notNull(),
  code: text("code").notNull().unique(),
  description: text("description"),
  scope: permissionScopeEnum("scope").notNull().default("self"),
  isCustomerFacing: boolean("is_customer_facing").default(false),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const enterpriseRolePermissions = pgTable("enterprise_role_permissions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  roleId: varchar("role_id").notNull().references(() => roles.id, { onDelete: "cascade" }),
  permissionId: varchar("permission_id").notNull().references(() => permissions.id, { onDelete: "cascade" }),
  scope: permissionScopeEnum("scope").notNull().default("self"),
  isGranted: boolean("is_granted").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const userCompanyAccess = pgTable("user_company_access", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  roleId: varchar("role_id").notNull().references(() => roles.id),
  isActive: boolean("is_active").default(true),
  grantedAt: timestamp("granted_at").defaultNow(),
  revokedAt: timestamp("revoked_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const userPermissionOverrides = pgTable("user_permission_overrides", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  permissionId: varchar("permission_id").notNull().references(() => permissions.id),
  scope: permissionScopeEnum("scope").notNull().default("self"),
  isGranted: boolean("is_granted").notNull(),
  reason: text("reason"),
  grantedBy: varchar("granted_by").references(() => users.id),
  expiresAt: timestamp("expires_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertPlatformModuleSchema = createInsertSchema(platformModules).omit({ id: true, createdAt: true });
export const insertLocationSchema = createInsertSchema(locations).omit({ id: true, createdAt: true });
export const insertTeamSchema = createInsertSchema(teams).omit({ id: true, createdAt: true });
export const insertEmployeeManagerRelationSchema = createInsertSchema(employeeManagerRelations).omit({ id: true, createdAt: true });
export const insertPermissionGroupSchema = createInsertSchema(permissionGroups).omit({ id: true, createdAt: true });
export const insertPermissionSchema = createInsertSchema(permissions).omit({ id: true, createdAt: true });
export const insertEnterpriseRolePermissionSchema = createInsertSchema(enterpriseRolePermissions).omit({ id: true, createdAt: true });
export const insertUserCompanyAccessSchema = createInsertSchema(userCompanyAccess).omit({ id: true, createdAt: true });
export const insertUserPermissionOverrideSchema = createInsertSchema(userPermissionOverrides).omit({ id: true, createdAt: true });

export type PlatformModule = typeof platformModules.$inferSelect;
export type InsertPlatformModule = z.infer<typeof insertPlatformModuleSchema>;
export type Location = typeof locations.$inferSelect;
export type InsertLocation = z.infer<typeof insertLocationSchema>;
export type Team = typeof teams.$inferSelect;
export type InsertTeam = z.infer<typeof insertTeamSchema>;
export type EmployeeManagerRelation = typeof employeeManagerRelations.$inferSelect;
export type InsertEmployeeManagerRelation = z.infer<typeof insertEmployeeManagerRelationSchema>;
export type PermissionGroup = typeof permissionGroups.$inferSelect;
export type InsertPermissionGroup = z.infer<typeof insertPermissionGroupSchema>;
export type Permission = typeof permissions.$inferSelect;
export type InsertPermission = z.infer<typeof insertPermissionSchema>;
export type EnterpriseRolePermission = typeof enterpriseRolePermissions.$inferSelect;
export type InsertEnterpriseRolePermission = z.infer<typeof insertEnterpriseRolePermissionSchema>;
export type UserCompanyAccess = typeof userCompanyAccess.$inferSelect;
export type InsertUserCompanyAccess = z.infer<typeof insertUserCompanyAccessSchema>;
export type UserPermissionOverride = typeof userPermissionOverrides.$inferSelect;
export type InsertUserPermissionOverride = z.infer<typeof insertUserPermissionOverrideSchema>;

// ── Payroll Summaries ─────────────────────────────────────────────────────────
export const payrollSummaries = pgTable("payroll_summaries", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  payrollRunId: varchar("payroll_run_id").notNull().references(() => payrollRuns.id),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  totalGross: numeric("total_gross").default("0"),
  totalDeductions: numeric("total_deductions").default("0"),
  totalNet: numeric("total_net").default("0"),
  totalEmployerTaxes: numeric("total_employer_taxes").default("0"),
  totalReimbursements: numeric("total_reimbursements").default("0"),
  totalFundingRequired: numeric("total_funding_required").default("0"),
  achCount: integer("ach_count").default(0),
  achAmount: numeric("ach_amount").default("0"),
  checkCount: integer("check_count").default(0),
  checkAmount: numeric("check_amount").default("0"),
  cashCount: integer("cash_count").default(0),
  cashAmount: numeric("cash_amount").default("0"),
  tradeCount: integer("trade_count").default(0),
  tradeAmount: numeric("trade_amount").default("0"),
  otherCount: integer("other_count").default(0),
  otherAmount: numeric("other_amount").default("0"),
  workerCount: integer("worker_count").default(0),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// ── Tenant Provisioning ───────────────────────────────────────────────────────

export const tenantLifecycleStateEnum = pgEnum("tenant_lifecycle_state", [
  "pending_activation",
  "active",
  "grace_period",
  "suspended",
  "reactivated",
  "cancelled",
]);

export const tenantCommercialGates = pgTable("tenant_commercial_gates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  agreementStatus: text("agreement_status").notNull().default("pending"), // pending | signed
  implementationFeeStatus: text("implementation_fee_status").notNull().default("pending"), // pending | paid
  subscriptionStatus: text("subscription_status").notNull().default("pending"), // pending | active
  paymentMethodStatus: text("payment_method_status").notNull().default("pending"), // pending | verified
  lifecycleState: tenantLifecycleStateEnum("lifecycle_state").notNull().default("pending_activation"),
  selectedTemplate: text("selected_template"), // template key
  provisionedAt: timestamp("provisioned_at"),
  suspendedAt: timestamp("suspended_at"),
  cancelledAt: timestamp("cancelled_at"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertPayrollSummarySchema = createInsertSchema(payrollSummaries).omit({ id: true, createdAt: true, updatedAt: true });
export type PayrollSummary = typeof payrollSummaries.$inferSelect;
export type InsertPayrollSummary = z.infer<typeof insertPayrollSummarySchema>;

// ── ACH Batches ───────────────────────────────────────────────────────────────
export const achBatches = pgTable("ach_batches", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  payrollRunId: varchar("payroll_run_id").notNull().references(() => payrollRuns.id),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  batchId: text("batch_id"),
  status: text("status").default("submitted"),
  submittedAt: timestamp("submitted_at"),
  settledAt: timestamp("settled_at"),
  settlementStatus: text("settlement_status"),
  batchFile: text("batch_file"),
  entryCount: integer("entry_count").default(0),
  totalAmount: numeric("total_amount").default("0"),
  failureCode: text("failure_code"),
  failureReason: text("failure_reason"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertAchBatchSchema = createInsertSchema(achBatches).omit({ id: true, createdAt: true, updatedAt: true });
export type AchBatch = typeof achBatches.$inferSelect;
export type InsertAchBatch = z.infer<typeof insertAchBatchSchema>;

// ── Payroll Transaction Runs ──────────────────────────────────────────────────
export const payrollTransactionRuns = pgTable("payroll_transaction_runs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  payrollRunId: varchar("payroll_run_id").notNull().references(() => payrollRuns.id),
  payrollItemId: varchar("payroll_item_id").references(() => payrollItems.id),
  workerId: varchar("worker_id").notNull().references(() => workers.id),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  paymentMethod: text("payment_method").default("check"),
  netPay: numeric("net_pay").default("0"),
  payDate: date("pay_date"),
  status: text("status").default("approved"),
  fundingAccountId: varchar("funding_account_id"),
  checkNumber: text("check_number"),
  achBatchId: varchar("ach_batch_id"),
  failureReason: text("failure_reason"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertPayrollTransactionRunSchema = createInsertSchema(payrollTransactionRuns).omit({ id: true, createdAt: true, updatedAt: true });
export type PayrollTransactionRun = typeof payrollTransactionRuns.$inferSelect;
export type InsertPayrollTransactionRun = z.infer<typeof insertPayrollTransactionRunSchema>;

export const tenantProvisioningAuditLogs = pgTable("tenant_provisioning_audit_logs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull(),
  eventType: text("event_type").notNull(),
  step: text("step"),
  status: text("status").notNull().default("success"), // success | failed | skipped
  details: text("details"),
  triggeredBy: text("triggered_by").default("system"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const tenantImplementationProjects = pgTable("tenant_implementation_projects", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  templateKey: text("template_key").notNull(),
  templateName: text("template_name").notNull(),
  status: text("status").notNull().default("in_progress"), // in_progress | completed | on_hold
  completedSteps: integer("completed_steps").notNull().default(0),
  totalSteps: integer("total_steps").notNull().default(0),
  checklistItems: text("checklist_items"), // JSON array
  internalTasks: text("internal_tasks"), // JSON array
  startedAt: timestamp("started_at").defaultNow(),
  completedAt: timestamp("completed_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertTenantCommercialGateSchema = createInsertSchema(tenantCommercialGates).omit({ id: true, createdAt: true, updatedAt: true });
export const insertTenantProvisioningAuditLogSchema = createInsertSchema(tenantProvisioningAuditLogs).omit({ id: true, createdAt: true });
export const insertTenantImplementationProjectSchema = createInsertSchema(tenantImplementationProjects).omit({ id: true, createdAt: true });

export type TenantCommercialGate = typeof tenantCommercialGates.$inferSelect;
export type InsertTenantCommercialGate = z.infer<typeof insertTenantCommercialGateSchema>;
export type TenantProvisioningAuditLog = typeof tenantProvisioningAuditLogs.$inferSelect;
export type InsertTenantProvisioningAuditLog = z.infer<typeof insertTenantProvisioningAuditLogSchema>;
export type TenantImplementationProject = typeof tenantImplementationProjects.$inferSelect;
export type InsertTenantImplementationProject = z.infer<typeof insertTenantImplementationProjectSchema>;

// ── Agreement Templates ─────────────────────────────────────────────────────
export const agreementTemplates = pgTable("agreement_templates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id, { onDelete: "cascade" }),
  templateKey: text("template_key").notNull(),
  templateName: text("template_name").notNull(),
  workerType: text("worker_type").notNull().default("contractor"),
  version: integer("version").notNull().default(1),
  status: text("status").notNull().default("draft"),
  htmlBody: text("html_body").notNull(),
  plainTextBody: text("plain_text_body"),
  schemaJson: text("schema_json"),
  isDefault: boolean("is_default").default(false),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertAgreementTemplateSchema = createInsertSchema(agreementTemplates).omit({ id: true, createdAt: true, updatedAt: true });
export type AgreementTemplate = typeof agreementTemplates.$inferSelect;
export type InsertAgreementTemplate = z.infer<typeof insertAgreementTemplateSchema>;

// ── Worker Agreements ───────────────────────────────────────────────────────
export const workerAgreements = pgTable("worker_agreements", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  workerId: varchar("worker_id").notNull().references(() => workers.id, { onDelete: "cascade" }),
  onboardingId: varchar("onboarding_id"),
  templateId: varchar("template_id").references(() => agreementTemplates.id),
  templateVersion: integer("template_version").notNull().default(1),
  renderedHtml: text("rendered_html").notNull(),
  status: text("status").notNull().default("pending_signature"),
  signatureProvider: text("signature_provider").default("internal"),
  signedAt: timestamp("signed_at"),
  signedByName: text("signed_by_name"),
  signedByWorkerId: varchar("signed_by_worker_id"),
  signatureData: text("signature_data"),
  voidedAt: timestamp("voided_at"),
  voidReason: text("void_reason"),
  mergeData: text("merge_data"),
  sentAt: timestamp("sent_at"),
  viewedAt: timestamp("viewed_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertWorkerAgreementSchema = createInsertSchema(workerAgreements).omit({ id: true, createdAt: true, updatedAt: true });
export type WorkerAgreement = typeof workerAgreements.$inferSelect;
export type InsertWorkerAgreement = z.infer<typeof insertWorkerAgreementSchema>;

// ── Worker Onboarding ───────────────────────────────────────────────────────
export const workerOnboarding = pgTable("worker_onboarding", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  workerId: varchar("worker_id").notNull().references(() => workers.id, { onDelete: "cascade" }),
  workerType: text("worker_type").notNull().default("contractor"),
  packageKey: text("package_key").notNull().default("contractor_standard"),
  status: text("status").notNull().default("draft"),
  inviteTokenHash: text("invite_token_hash"),
  inviteExpiresAt: timestamp("invite_expires_at"),
  startedAt: timestamp("started_at"),
  submittedAt: timestamp("submitted_at"),
  approvedAt: timestamp("approved_at"),
  approvedBy: varchar("approved_by"),
  completionPercent: integer("completion_percent").default(0),
  currentStepKey: text("current_step_key"),
  agreementTemplateId: varchar("agreement_template_id"),
  managerNotes: text("manager_notes"),
  managerData: text("manager_data"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertWorkerOnboardingSchema = createInsertSchema(workerOnboarding).omit({ id: true, createdAt: true, updatedAt: true });
export type WorkerOnboarding = typeof workerOnboarding.$inferSelect;
export type InsertWorkerOnboarding = z.infer<typeof insertWorkerOnboardingSchema>;

// ── Onboarding Steps ────────────────────────────────────────────────────────
export const onboardingSteps = pgTable("onboarding_steps", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  onboardingId: varchar("onboarding_id").notNull().references(() => workerOnboarding.id, { onDelete: "cascade" }),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  workerId: varchar("worker_id").notNull().references(() => workers.id, { onDelete: "cascade" }),
  stepKey: text("step_key").notNull(),
  stepType: text("step_type").notNull(),
  title: text("title").notNull(),
  description: text("description"),
  sequence: integer("sequence").notNull().default(0),
  required: boolean("required").default(true),
  status: text("status").notNull().default("not_started"),
  assignedToRole: text("assigned_to_role").notNull().default("worker"),
  dependsOnStepKeys: text("depends_on_step_keys"),
  dataJson: text("data_json"),
  reviewNotes: text("review_notes"),
  submittedAt: timestamp("submitted_at"),
  reviewedAt: timestamp("reviewed_at"),
  reviewedBy: varchar("reviewed_by"),
  completedAt: timestamp("completed_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertOnboardingStepSchema = createInsertSchema(onboardingSteps).omit({ id: true, createdAt: true, updatedAt: true });
export type OnboardingStep = typeof onboardingSteps.$inferSelect;
export type InsertOnboardingStep = z.infer<typeof insertOnboardingStepSchema>;

// ── Worker Onboarding Documents ─────────────────────────────────────────────
export const workerOnboardingDocuments = pgTable("worker_onboarding_documents", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  workerId: varchar("worker_id").notNull().references(() => workers.id, { onDelete: "cascade" }),
  onboardingId: varchar("onboarding_id").notNull().references(() => workerOnboarding.id, { onDelete: "cascade" }),
  stepId: varchar("step_id").references(() => onboardingSteps.id),
  documentType: text("document_type").notNull(),
  fileUrl: text("file_url"),
  storageKey: text("storage_key"),
  mimeType: text("mime_type"),
  documentStatus: text("document_status").notNull().default("uploaded"),
  templateId: varchar("template_id"),
  workerAgreementId: varchar("worker_agreement_id"),
  signatureCompletedAt: timestamp("signature_completed_at"),
  reviewedAt: timestamp("reviewed_at"),
  reviewedBy: varchar("reviewed_by"),
  metadataJson: text("metadata_json"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertWorkerOnboardingDocumentSchema = createInsertSchema(workerOnboardingDocuments).omit({ id: true, createdAt: true, updatedAt: true });
export type WorkerOnboardingDocument = typeof workerOnboardingDocuments.$inferSelect;
export type InsertWorkerOnboardingDocument = z.infer<typeof insertWorkerOnboardingDocumentSchema>;

// ── Onboarding Audit Log ────────────────────────────────────────────────────
export const onboardingAuditLog = pgTable("onboarding_audit_log", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  workerId: varchar("worker_id").notNull().references(() => workers.id, { onDelete: "cascade" }),
  onboardingId: varchar("onboarding_id").notNull().references(() => workerOnboarding.id, { onDelete: "cascade" }),
  stepId: varchar("step_id"),
  actorUserId: varchar("actor_user_id"),
  actorType: text("actor_type").notNull().default("system"),
  eventType: text("event_type").notNull(),
  beforeJson: text("before_json"),
  afterJson: text("after_json"),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertOnboardingAuditLogSchema = createInsertSchema(onboardingAuditLog).omit({ id: true, createdAt: true });
export type OnboardingAuditLogEntry = typeof onboardingAuditLog.$inferSelect;
export type InsertOnboardingAuditLogEntry = z.infer<typeof insertOnboardingAuditLogSchema>;

// ── Tax Filing Snapshots (persisted tax wizard calculations) ────────────────
export const taxFilingSnapshots = pgTable("tax_filing_snapshots", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  legalEntityId: varchar("legal_entity_id"),
  taxYear: integer("tax_year").notNull(),
  taxPeriod: text("tax_period"),
  formType: text("form_type").notNull(),
  periodStart: date("period_start"),
  periodEnd: date("period_end"),
  status: text("status").default("draft"),
  generatedDataJson: text("generated_data_json"),
  generatedAt: timestamp("generated_at"),
  generatedByUserId: varchar("generated_by_user_id"),
  reviewedAt: timestamp("reviewed_at"),
  reviewedByUserId: varchar("reviewed_by_user_id"),
  approvedAt: timestamp("approved_at"),
  approvedByUserId: varchar("approved_by_user_id"),
  filedAt: timestamp("filed_at"),
  filedByUserId: varchar("filed_by_user_id"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertTaxFilingSnapshotSchema = createInsertSchema(taxFilingSnapshots).omit({ id: true, createdAt: true, updatedAt: true });
export type TaxFilingSnapshot = typeof taxFilingSnapshots.$inferSelect;
export type InsertTaxFilingSnapshot = z.infer<typeof insertTaxFilingSnapshotSchema>;

// ══════════════════════════════════════════════════════════════════════════════
// UNIFIED BILLING DOCUMENTS MODULE (Invoices + Proposals)
// ══════════════════════════════════════════════════════════════════════════════

// ── Company Branding Profiles ─────────────────────────────────────────────────
export const companyBranding = pgTable("company_branding", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  logoPath: text("logo_path"),
  logoUrl: text("logo_url"),
  legalName: text("legal_name"),
  dbaName: text("dba_name"),
  billingAddress: text("billing_address"),
  billingCity: text("billing_city"),
  billingState: text("billing_state"),
  billingZip: text("billing_zip"),
  billingCountry: text("billing_country").default("US"),
  phone: text("phone"),
  email: text("email"),
  website: text("website"),
  taxId: text("tax_id"),
  accentColor: text("accent_color").default("#0d9488"),
  footerText: text("footer_text"),
  defaultPaymentInstructions: text("default_payment_instructions"),
  defaultInvoiceTerms: text("default_invoice_terms").default("Payment due within 30 days."),
  defaultProposalTerms: text("default_proposal_terms"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertCompanyBrandingSchema = createInsertSchema(companyBranding).omit({ id: true, createdAt: true, updatedAt: true });
export type CompanyBranding = typeof companyBranding.$inferSelect;
export type InsertCompanyBranding = z.infer<typeof insertCompanyBrandingSchema>;

// ── Biz Document Templates ────────────────────────────────────────────────────
export const bizDocumentTemplates = pgTable("biz_document_templates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id), // null = system template
  documentType: text("document_type").notNull().default("invoice"), // invoice | proposal
  name: text("name").notNull(),
  slug: text("slug").notNull(),
  description: text("description"),
  isSystem: boolean("is_system").default(true),
  isActive: boolean("is_active").default(true),
  previewColor: text("preview_color").default("#0d9488"),
  config: text("config"), // JSON
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertBizDocumentTemplateSchema = createInsertSchema(bizDocumentTemplates).omit({ id: true, createdAt: true });
export type BizDocumentTemplate = typeof bizDocumentTemplates.$inferSelect;
export type InsertBizDocumentTemplate = z.infer<typeof insertBizDocumentTemplateSchema>;

// ── Biz Documents (unified invoices + proposals) ───────────────────────────────
export const bizDocuments = pgTable("biz_documents", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  documentType: text("document_type").notNull().default("invoice"), // invoice | proposal | estimate | quote | credit_memo
  documentNumber: text("document_number"),
  status: text("status").notNull().default("draft"),
  // Ownership / authorship
  createdByUserId: varchar("created_by_user_id").references(() => users.id),
  ownerEntityType: text("owner_entity_type").default("company"), // company | contractor
  ownerEntityId: varchar("owner_entity_id"), // workerId for contractor-owned docs
  submittedByUserId: varchar("submitted_by_user_id").references(() => users.id),
  // Assignment target
  assignedToEntityType: text("assigned_to_entity_type"), // client | contractor | department
  assignedToEntityId: varchar("assigned_to_entity_id"),
  assignedToName: text("assigned_to_name"),
  assignedToEmail: text("assigned_to_email"),
  // Template + branding
  templateId: varchar("template_id").references(() => bizDocumentTemplates.id),
  templateSlug: text("template_slug").default("modern_clean"),
  // Dates
  issueDate: date("issue_date"),
  dueDate: date("due_date"),
  expirationDate: date("expiration_date"),
  servicePeriodStart: date("service_period_start"),
  servicePeriodEnd: date("service_period_end"),
  // Financials
  subtotal: numeric("subtotal").default("0"),
  taxRate: numeric("tax_rate").default("0"),
  taxTotal: numeric("tax_total").default("0"),
  discountTotal: numeric("discount_total").default("0"),
  total: numeric("total").default("0"),
  currency: text("currency").default("USD"),
  // References
  poNumber: text("po_number"),
  internalReference: text("internal_reference"),
  title: text("title"),
  notes: text("notes"),
  terms: text("terms"),
  paymentInstructions: text("payment_instructions"),
  // Reviewer actions
  reviewedByUserId: varchar("reviewed_by_user_id").references(() => users.id),
  reviewedAt: timestamp("reviewed_at"),
  rejectionReason: text("rejection_reason"),
  revisionNotes: text("revision_notes"),
  // Payment
  paidAt: timestamp("paid_at"),
  paidAmount: numeric("paid_amount"),
  paymentReference: text("payment_reference"),
  // Conversion (proposal → invoice)
  convertedFromId: varchar("converted_from_id"),
  convertedToId: varchar("converted_to_id"),
  // Metadata
  metadata: text("metadata"), // JSON
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertBizDocumentSchema = createInsertSchema(bizDocuments).omit({ id: true, createdAt: true, updatedAt: true });
export type BizDocument = typeof bizDocuments.$inferSelect;
export type InsertBizDocument = z.infer<typeof insertBizDocumentSchema>;

// ── Biz Document Line Items ───────────────────────────────────────────────────
export const bizDocumentItems = pgTable("biz_document_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  documentId: varchar("document_id").notNull().references(() => bizDocuments.id),
  description: text("description").notNull(),
  quantity: numeric("quantity").default("1"),
  unitPrice: numeric("unit_price").default("0"),
  amount: numeric("amount").default("0"),
  taxable: boolean("taxable").default(true),
  sortOrder: integer("sort_order").default(0),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertBizDocumentItemSchema = createInsertSchema(bizDocumentItems).omit({ id: true, createdAt: true });
export type BizDocumentItem = typeof bizDocumentItems.$inferSelect;
export type InsertBizDocumentItem = z.infer<typeof insertBizDocumentItemSchema>;

// ── Biz Document Attachments ──────────────────────────────────────────────────
export const bizDocumentAttachments = pgTable("biz_document_attachments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  documentId: varchar("document_id").notNull().references(() => bizDocuments.id),
  filePath: text("file_path").notNull(),
  fileName: text("file_name"),
  fileType: text("file_type"),
  fileSize: integer("file_size"),
  uploadedByUserId: varchar("uploaded_by_user_id").references(() => users.id),
  uploadedAt: timestamp("uploaded_at").defaultNow(),
});

export const insertBizDocumentAttachmentSchema = createInsertSchema(bizDocumentAttachments).omit({ id: true, uploadedAt: true });
export type BizDocumentAttachment = typeof bizDocumentAttachments.$inferSelect;
export type InsertBizDocumentAttachment = z.infer<typeof insertBizDocumentAttachmentSchema>;

// ── Notification Templates (admin-editable) ───────────────────────────────────
export const notificationTemplates = pgTable("notification_templates", {
  id: serial("id").primaryKey(),
  eventType: varchar("event_type", { length: 100 }).notNull().unique(),
  label: varchar("label", { length: 200 }).notNull(),
  description: text("description"),
  emailEnabled: boolean("email_enabled").default(true).notNull(),
  smsEnabled: boolean("sms_enabled").default(true).notNull(),
  emailSubject: varchar("email_subject", { length: 300 }).notNull(),
  emailBody: text("email_body").notNull(),
  smsBody: text("sms_body").notNull(),
  variables: jsonb("variables").$type<string[]>().default([]),
  updatedAt: timestamp("updated_at").defaultNow(),
  updatedBy: varchar("updated_by", { length: 100 }),
});

export const insertNotificationTemplateSchema = createInsertSchema(notificationTemplates).omit({ id: true, updatedAt: true });
export type NotificationTemplate = typeof notificationTemplates.$inferSelect;
export type InsertNotificationTemplate = z.infer<typeof insertNotificationTemplateSchema>;

// ── Biz Document Status History ───────────────────────────────────────────────
export const bizDocumentHistory = pgTable("biz_document_history", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  documentId: varchar("document_id").notNull().references(() => bizDocuments.id),
  fromStatus: text("from_status"),
  toStatus: text("to_status").notNull(),
  changedByUserId: varchar("changed_by_user_id").references(() => users.id),
  changedByName: text("changed_by_name"),
  changedAt: timestamp("changed_at").defaultNow(),
  note: text("note"),
});

export const insertBizDocumentHistorySchema = createInsertSchema(bizDocumentHistory).omit({ id: true, changedAt: true });
export type BizDocumentHistory = typeof bizDocumentHistory.$inferSelect;
export type InsertBizDocumentHistory = z.infer<typeof insertBizDocumentHistorySchema>;

// ── Check Print Audit Logs ─────────────────────────────────────────────────────
export const checkPrintAuditLogs = pgTable("check_print_audit_logs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  payrollRunId: varchar("payroll_run_id").references(() => payrollRuns.id),
  companyId: varchar("company_id").references(() => companies.id),
  initiatedByUserId: varchar("initiated_by_user_id").references(() => users.id),
  checkCount: integer("check_count").default(0),
  totalAmount: numeric("total_amount"),
  fundingAccountId: varchar("funding_account_id"),
  micrValidation: text("micr_validation"),
  validationErrors: jsonb("validation_errors").$type<Array<{ workerId: string; workerName: string; errors: string[] }>>().default([]),
  printBlocked: boolean("print_blocked").default(false),
  templateId: varchar("template_id"),
  renderEngine: text("render_engine").default("browser-print"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertCheckPrintAuditLogSchema = createInsertSchema(checkPrintAuditLogs).omit({ id: true, createdAt: true });
export type CheckPrintAuditLog = typeof checkPrintAuditLogs.$inferSelect;
export type InsertCheckPrintAuditLog = z.infer<typeof insertCheckPrintAuditLogSchema>;

// ── Stripe Treasury Outbound Payments ─────────────────────────────────────────
export const treasuryOutboundPayments = pgTable("treasury_outbound_payments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  payrollRunId: varchar("payroll_run_id").references(() => payrollRuns.id),
  workerId: varchar("worker_id").references(() => workers.id),
  stripeOutboundPaymentId: text("stripe_outbound_payment_id").unique(),
  stripeFinancialAccountId: text("stripe_financial_account_id"),
  amount: integer("amount").notNull(),
  currency: text("currency").default("usd"),
  status: text("status").notNull().default("pending"),
  recipientName: text("recipient_name"),
  routingNumber: text("routing_number"),
  accountNumber: text("account_number"),
  memo: text("memo"),
  errorMessage: text("error_message"),
  stripeRawStatus: text("stripe_raw_status"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertTreasuryOutboundPaymentSchema = createInsertSchema(treasuryOutboundPayments).omit({ id: true, createdAt: true, updatedAt: true });
export type TreasuryOutboundPayment = typeof treasuryOutboundPayments.$inferSelect;
export type InsertTreasuryOutboundPayment = z.infer<typeof insertTreasuryOutboundPaymentSchema>;

// ── Weekly KPI Goals ──────────────────────────────────────────────────────────
export const weeklyLaborGoals = pgTable("weekly_labor_goals", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  costCenterId: varchar("cost_center_id"),
  jobId: varchar("job_id"),
  weekStart: date("week_start").notNull(),
  targetAmount: numeric("target_amount").notNull().default("0"),
  autoRecur: boolean("auto_recur").default(false),
  createdBy: varchar("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertWeeklyLaborGoalSchema = createInsertSchema(weeklyLaborGoals).omit({ id: true, createdAt: true });
export type WeeklyLaborGoal = typeof weeklyLaborGoals.$inferSelect;
export type InsertWeeklyLaborGoal = z.infer<typeof insertWeeklyLaborGoalSchema>;

export const weeklyRevenueGoals = pgTable("weekly_revenue_goals", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  costCenterId: varchar("cost_center_id"),
  jobId: varchar("job_id"),
  weekStart: date("week_start").notNull(),
  targetAmount: numeric("target_amount").notNull().default("0"),
  autoRecur: boolean("auto_recur").default(false),
  createdBy: varchar("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertWeeklyRevenueGoalSchema = createInsertSchema(weeklyRevenueGoals).omit({ id: true, createdAt: true });
export type WeeklyRevenueGoal = typeof weeklyRevenueGoals.$inferSelect;
export type InsertWeeklyRevenueGoal = z.infer<typeof insertWeeklyRevenueGoalSchema>;

// ── Inventory Items ────────────────────────────────────────────────────────────
export const inventoryItems = pgTable("inventory_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  name: text("name").notNull(),
  quantity: numeric("quantity").notNull().default("0"),
  unit: text("unit"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertInventoryItemSchema = createInsertSchema(inventoryItems).omit({ id: true, createdAt: true, updatedAt: true });
export type InventoryItem = typeof inventoryItems.$inferSelect;
export type InsertInventoryItem = z.infer<typeof insertInventoryItemSchema>;

export const smtpConfig = pgTable("smtp_config", {
  id: serial("id").primaryKey(),
  host: text("host"),
  port: integer("port").default(587),
  username: text("username"),
  passwordHash: text("password_hash"),
  hasPassword: boolean("has_password").default(false),
  tlsMode: text("tls_mode").default("starttls"),
  fromName: text("from_name"),
  fromEmail: text("from_email"),
  isConfigured: boolean("is_configured").default(false),
  lastTestedAt: timestamp("last_tested_at"),
  lastTestResult: text("last_test_result"),
  updatedAt: timestamp("updated_at").defaultNow(),
  updatedBy: text("updated_by"),
});

export const insertSmtpConfigSchema = createInsertSchema(smtpConfig).omit({ id: true, updatedAt: true });
export type SmtpConfig = typeof smtpConfig.$inferSelect;
export type InsertSmtpConfig = z.infer<typeof insertSmtpConfigSchema>;

export const smsConfig = pgTable("sms_config", {
  id: serial("id").primaryKey(),
  provider: text("provider").default("twilio"),
  accountSid: text("account_sid"),
  hasAuthToken: boolean("has_auth_token").default(false),
  authTokenHash: text("auth_token_hash"),
  fromNumber: text("from_number"),
  messagingServiceSid: text("messaging_service_sid"),
  useMessagingService: boolean("use_messaging_service").default(false),
  webhookUrl: text("webhook_url").default("https://mypaylink.app/api/twilio/sms/inbound"),
  webhookFallbackUrl: text("webhook_fallback_url").default("https://mypaylink.app/api/twilio/sms/fallback"),
  statusCallbackUrl: text("status_callback_url").default("https://mypaylink.app/api/twilio/sms/status"),
  isConfigured: boolean("is_configured").default(false),
  lastTestedAt: timestamp("last_tested_at"),
  lastTestResult: text("last_test_result"),
  updatedAt: timestamp("updated_at").defaultNow(),
  updatedBy: text("updated_by"),
});

export const insertSmsConfigSchema = createInsertSchema(smsConfig).omit({ id: true, updatedAt: true });
export type SmsConfig = typeof smsConfig.$inferSelect;
export type InsertSmsConfig = z.infer<typeof insertSmsConfigSchema>;

// ── Feature Registry ──────────────────────────────────────────────────────────
// Canonical list of all product features, managed by platform admins.
export const featureRegistry = pgTable("feature_registry", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  featureKey: text("feature_key").notNull().unique(),
  module: text("module").notNull(),
  featureName: text("feature_name").notNull(),
  layer: text("layer").notNull(), // "platform" | "tenant" | "employee"
  tier: text("tier").notNull().default("all"), // "starter" | "professional" | "enterprise" | "all"
  description: text("description"),
  defaultOn: boolean("default_on").notNull().default(true),
  isBeta: boolean("is_beta").notNull().default(false),
  billingImpact: boolean("billing_impact").notNull().default(false),
  sortOrder: integer("sort_order").default(0),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertFeatureRegistrySchema = createInsertSchema(featureRegistry).omit({ id: true, createdAt: true });
export type FeatureRegistry = typeof featureRegistry.$inferSelect;
export type InsertFeatureRegistry = z.infer<typeof insertFeatureRegistrySchema>;

// Per-tenant feature overrides (enables/disables a feature for a specific company).
export const featureOverrides = pgTable("feature_overrides", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull(),
  featureKey: text("feature_key").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  expiresAt: timestamp("expires_at"),
  notes: text("notes"),
  enabledBy: varchar("enabled_by"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertFeatureOverridesSchema = createInsertSchema(featureOverrides).omit({ id: true, createdAt: true, updatedAt: true });
export type FeatureOverride = typeof featureOverrides.$inferSelect;
export type InsertFeatureOverride = z.infer<typeof insertFeatureOverridesSchema>;

// Audit log for all feature activation/deactivation events.
export const featureActivationLog = pgTable("feature_activation_log", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id"),
  companyName: text("company_name"),
  featureKey: text("feature_key").notNull(),
  action: text("action").notNull(), // "enabled" | "disabled" | "expiry_updated"
  performedBy: varchar("performed_by"),
  performedByName: text("performed_by_name"),
  notes: text("notes"),
  expiresAt: timestamp("expires_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertFeatureActivationLogSchema = createInsertSchema(featureActivationLog).omit({ id: true, createdAt: true });
export type FeatureActivationLog = typeof featureActivationLog.$inferSelect;
export type InsertFeatureActivationLog = z.infer<typeof insertFeatureActivationLogSchema>;

// ── Tenants (top-level billing/legal entity, sits above companies) ───────────
// A Tenant is the SaaS customer account. One tenant can own multiple companies.
// Existing company-as-tenant patterns remain unchanged; this is additive.
export const tenants = pgTable("tenants", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  status: text("status").notNull().default("active"), // active | trial | demo | suspended | cancelled
  primaryAdminUserId: varchar("primary_admin_user_id"),
  billingContactName: text("billing_contact_name"),
  billingContactEmail: text("billing_contact_email"),
  stripeCustomerId: text("stripe_customer_id"),
  defaultTimezone: text("default_timezone").default("America/Los_Angeles"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});
export const insertTenantSchema = createInsertSchema(tenants).omit({ id: true, createdAt: true, updatedAt: true });
export type Tenant = typeof tenants.$inferSelect;
export type InsertTenant = z.infer<typeof insertTenantSchema>;

// ── Tenant ↔ Company membership ───────────────────────────────────────────────
export const tenantCompanies = pgTable("tenant_companies", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId: varchar("tenant_id").notNull(),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  isPrimary: boolean("is_primary").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow(),
});
export const insertTenantCompanySchema = createInsertSchema(tenantCompanies).omit({ id: true, createdAt: true });
export type TenantCompany = typeof tenantCompanies.$inferSelect;
export type InsertTenantCompany = z.infer<typeof insertTenantCompanySchema>;

/**
 * Concierge Launch Option A, blocker 1 — an audited record of platform staff
 * declaring "I'm assisting this tenant now, here's why." This is the narrow
 * scope this launch batch targets: a logged, time-boxed grant, not a full
 * session-impersonation / view-as-tenant capability (that's a much larger,
 * cross-cutting change — same deferral the original Phase 0.5 plan made for
 * "full impersonation banner/expiry UI"). Platform staff already reach any
 * tenant's data through the existing platform-console routes (all gated by
 * role, not company membership); what was missing was an audit trail of when
 * and why. `expiresAt` self-expires a session that's never explicitly ended.
 */
export const supportSessions = pgTable("support_sessions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  platformUserId: varchar("platform_user_id").notNull(),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  reason: text("reason").notNull(),
  startedAt: timestamp("started_at").defaultNow(),
  expiresAt: timestamp("expires_at").notNull(),
  endedAt: timestamp("ended_at"),
});
export const insertSupportSessionSchema = createInsertSchema(supportSessions).omit({ id: true, startedAt: true });
export type SupportSession = typeof supportSessions.$inferSelect;
export type InsertSupportSession = z.infer<typeof insertSupportSessionSchema>;

// ── Earning Types ─────────────────────────────────────────────────────────────
export const earningTypes = pgTable("earning_types", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull(),
  code: text("code").notNull(),   // commission | hourly | salary | bonus
  label: text("label").notNull(),
  isTaxable: boolean("is_taxable").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});
export const insertEarningTypeSchema = createInsertSchema(earningTypes).omit({ id: true, createdAt: true });
export type EarningType = typeof earningTypes.$inferSelect;
export type InsertEarningType = z.infer<typeof insertEarningTypeSchema>;

// ── Commissions ───────────────────────────────────────────────────────────────
export const commissions = pgTable("commissions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull(),
  workerId: varchar("worker_id").notNull(),
  amount: numeric("amount").notNull(),
  hours: numeric("hours").default("0"),        // commission hours worked (optional)
  description: text("description"),
  sourceType: text("source_type").default("manual"), // manual | order | deal
  sourceId: varchar("source_id"),
  earnedDate: date("earned_date").notNull(),
  status: text("status").default("pending"),  // pending | approved | paid
  payrollRunId: varchar("payroll_run_id"),     // set when marked paid
  paidAt: timestamp("paid_at"),               // timestamp when marked paid via payroll
  createdAt: timestamp("created_at").defaultNow(),
});
export const insertCommissionSchema = createInsertSchema(commissions).omit({ id: true, createdAt: true });
export type Commission = typeof commissions.$inferSelect;
export type InsertCommission = z.infer<typeof insertCommissionSchema>;

// ── Pay Stub Line Items ───────────────────────────────────────────────────────
export const payStubLineItems = pgTable("pay_stub_line_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  payrollItemId: varchar("payroll_item_id").notNull(),
  earningTypeId: varchar("earning_type_id"),
  description: text("description"),
  amount: numeric("amount").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});
export const insertPayStubLineItemSchema = createInsertSchema(payStubLineItems).omit({ id: true, createdAt: true });
export type PayStubLineItem = typeof payStubLineItems.$inferSelect;
export type InsertPayStubLineItem = z.infer<typeof insertPayStubLineItemSchema>;

// ── Privacy Actions Audit Log (GDPR / SOC 2) ─────────────────────────────────
// Records consent changes, data exports, anonymizations, retention policy changes,
// MFA enrollment/disable events, and breach notifications.
export const privacyAuditLog = pgTable("privacy_audit_log", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  /** User who performed the action (or "system") */
  actorUserId: varchar("actor_user_id").notNull(),
  /** Action type: data_export | data_anonymization | consent_change |
   *  retention_policy_change | mfa_enrolled | mfa_disabled |
   *  breach_notification | data_access */
  actionType: text("action_type").notNull(),
  /** The worker/user whose personal data was acted upon */
  dataSubjectId: varchar("data_subject_id"),
  /** Tenant ID — post Phase 3A backfill: real tenants.id. Pre-3A rows: contained company_id (corrected by migration). */
  tenantId: varchar("tenant_id"),
  /** Real company ID context — added Phase 3A. Use for company-scoped queries instead of tenantId. */
  companyId: varchar("company_id"),
  /** JSON or free-text detail about the action */
  detail: text("detail"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertPrivacyAuditLogSchema = createInsertSchema(privacyAuditLog).omit({ id: true, createdAt: true });
export type PrivacyAuditLog = typeof privacyAuditLog.$inferSelect;
export type InsertPrivacyAuditLog = z.infer<typeof insertPrivacyAuditLogSchema>;

// ── Breach Incidents ──────────────────────────────────────────────────────────
export const breachIncidents = pgTable("breach_incidents", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  actorUserId: varchar("actor_user_id").notNull(),
  /** Tenant ID — post Phase 3A backfill: real tenants.id. Pre-3A rows: contained company_id (corrected by migration). */
  tenantId: varchar("tenant_id"),
  /** Company that reported the breach — added Phase 3A. Use for company-scoped queries. */
  companyId: varchar("company_id"),
  discoveredAt: timestamp("discovered_at").notNull(),
  nature: text("nature").notNull(),
  dataCategories: text("data_categories").notNull(),
  approximateSubjects: integer("approximate_subjects").default(0),
  responseActions: text("response_actions").notNull(),
  dpaNotified: boolean("dpa_notified").default(false),
  subjectsNotified: boolean("subjects_notified").default(false),
  containmentComplete: boolean("containment_complete").default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertBreachIncidentSchema = createInsertSchema(breachIncidents).omit({ id: true, createdAt: true });
export type BreachIncident = typeof breachIncidents.$inferSelect;
export type InsertBreachIncident = z.infer<typeof insertBreachIncidentSchema>;

// ── Compliance Engine (Task #2) ───────────────────────────────────────────────

export const jurisdictions = pgTable("jurisdictions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  code: text("code").notNull().unique(),       // e.g. "CA", "NY"
  name: text("name").notNull(),               // e.g. "California"
  country: text("country").notNull().default("US"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertJurisdictionSchema = createInsertSchema(jurisdictions).omit({ id: true, createdAt: true });
export type Jurisdiction = typeof jurisdictions.$inferSelect;
export type InsertJurisdiction = z.infer<typeof insertJurisdictionSchema>;

export const laborRules = pgTable("labor_rules", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  jurisdictionId: varchar("jurisdiction_id").notNull().references(() => jurisdictions.id),
  ruleType: text("rule_type").notNull(),
  // e.g. "daily_ot_threshold_1", "daily_ot_threshold_2", "weekly_ot_threshold",
  // "meal_break_trigger_1", "meal_break_trigger_2", "rest_break_period",
  // "split_shift_premium", "reporting_time_min_pay", "min_wage",
  // "sick_leave_accrual_rate", "sick_leave_max_hours", "final_paycheck_discharge",
  // "final_paycheck_resignation", "exempt_salary_multiplier", "seventh_day_ot_threshold"
  ruleValue: numeric("rule_value").notNull(),  // numeric threshold or rate
  ruleUnit: text("rule_unit"),                 // "hours", "dollars", "days", "multiplier"
  overrideLevel: text("override_level").default("state"),  // state | company | worker
  wageOrderNumber: text("wage_order_number"),  // IWC Wage Order (e.g. "14") — null = all orders
  /** When set, this rule applies only to the specified company (company-level override). */
  companyId: text("company_id").references(() => companies.id),
  /** When set, this rule applies only to the specified worker (worker-level override). */
  workerId: text("worker_id").references(() => workers.id),
  effectiveDate: date("effective_date").notNull(),
  expirationDate: date("expiration_date"),
  description: text("description"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertLaborRuleSchema = createInsertSchema(laborRules).omit({ id: true, createdAt: true });
export type LaborRule = typeof laborRules.$inferSelect;
export type InsertLaborRule = z.infer<typeof insertLaborRuleSchema>;

export const taxRules = pgTable("tax_rules", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  jurisdictionId: varchar("jurisdiction_id").notNull().references(() => jurisdictions.id),
  ruleType: text("rule_type").notNull(),
  // e.g. "sdi_rate", "sui_rate", "ett_rate", "pit_withholding_method"
  ruleValue: numeric("rule_value").notNull(),
  ruleUnit: text("rule_unit"),
  effectiveDate: date("effective_date").notNull(),
  expirationDate: date("expiration_date"),
  description: text("description"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertTaxRuleSchema = createInsertSchema(taxRules).omit({ id: true, createdAt: true });
export type TaxRule = typeof taxRules.$inferSelect;
export type InsertTaxRule = z.infer<typeof insertTaxRuleSchema>;

export const companyComplianceProfiles = pgTable("company_compliance_profiles", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().unique().references(() => companies.id),
  jurisdictionId: varchar("jurisdiction_id").references(() => jurisdictions.id),
  /** IWC wage order number (e.g. "1", "4", "5", "7", "9", "14", "16") */
  wageOrderNumber: text("wage_order_number"),
  /** Overrides state minimum wage (dollars/hour) */
  localMinWage: numeric("local_min_wage"),
  /** Whether CA daily OT rules are enforced for this company */
  enforceDailyOt: boolean("enforce_daily_ot").default(true),
  /** Whether meal break rules are enforced */
  enforceMealBreaks: boolean("enforce_meal_breaks").default(true),
  /** Whether rest break rules are enforced */
  enforceRestBreaks: boolean("enforce_rest_breaks").default(true),
  /** Whether CA weekly OT (>40h) rules are enforced */
  enforceWeeklyOt: boolean("enforce_weekly_ot").default(true),
  /** Whether 7th-consecutive-day rules are enforced */
  enforceSeventhDay: boolean("enforce_seventh_day").default(true),
  /** Whether minimum wage checks are enforced */
  enforceMinWage: boolean("enforce_min_wage").default(true),
  /** Whether final paycheck timing rules are enforced */
  enforceFinalPaycheck: boolean("enforce_final_paycheck").default(true),
  /** When true, payroll run approval is blocked until preflight passes */
  preflightRequired: boolean("preflight_required").default(true),
  /** Free-form compliance notes for this company */
  customNotes: text("custom_notes"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertCompanyComplianceProfileSchema = createInsertSchema(companyComplianceProfiles).omit({ id: true, createdAt: true, updatedAt: true });
export type CompanyComplianceProfile = typeof companyComplianceProfiles.$inferSelect;
export type InsertCompanyComplianceProfile = z.infer<typeof insertCompanyComplianceProfileSchema>;

export const workerComplianceProfiles = pgTable("worker_compliance_profiles", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  workerId: varchar("worker_id").notNull().unique().references(() => workers.id),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  /** Exempt/nonexempt under CA wage orders */
  exemptStatus: text("exempt_status").default("nonexempt"),
  /** Override minimum wage for this worker (null = use company/state) */
  minWageOverride: numeric("min_wage_override"),
  /** ABC test field A: worker free from control/direction of hiring entity */
  abcTestA: boolean("abc_test_a"),
  /** ABC test field B: work performed outside usual course of hiring entity's business */
  abcTestB: boolean("abc_test_b"),
  /** ABC test field C: worker customarily engaged in independently established trade/occupation */
  abcTestC: boolean("abc_test_c"),
  /** Notes on classification determination */
  classificationNotes: text("classification_notes"),
  /** Date of contractor agreement execution */
  contractorAgreementDate: date("contractor_agreement_date"),
  /** Most recent I-9 date */
  lastI9Date: date("last_i9_date"),
  /** Current sick leave balance (hours) */
  sickLeaveBalance: numeric("sick_leave_balance"),
  /** Misc compliance notes */
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertWorkerComplianceProfileSchema = createInsertSchema(workerComplianceProfiles).omit({ id: true, createdAt: true, updatedAt: true });
export type WorkerComplianceProfile = typeof workerComplianceProfiles.$inferSelect;
export type InsertWorkerComplianceProfile = z.infer<typeof insertWorkerComplianceProfileSchema>;

export const complianceAuditEvents = pgTable("compliance_audit_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  payrollRunId: varchar("payroll_run_id").references(() => payrollRuns.id),
  workerId: varchar("worker_id").references(() => workers.id),
  ruleId: varchar("rule_id").references(() => laborRules.id),
  ruleType: text("rule_type").notNull(),
  entityType: text("entity_type").notNull().default("worker"), // worker | company | payroll_run
  entityId: text("entity_id").notNull(),
  severity: text("severity").notNull(), // block | warn | info
  message: text("message").notNull(),
  detail: jsonb("detail"),
  resolvedAt: timestamp("resolved_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertComplianceAuditEventSchema = createInsertSchema(complianceAuditEvents).omit({ id: true, createdAt: true });
export type ComplianceAuditEvent = typeof complianceAuditEvents.$inferSelect;
export type InsertComplianceAuditEvent = z.infer<typeof insertComplianceAuditEventSchema>;

// ── Tax Engine Tables (Task #4) ───────────────────────────────────────────────

/**
 * payroll_item_taxes — one row per tax line per payroll item.
 * Populated by the tax engine at processing time; never computed on-the-fly.
 */
export const payrollItemTaxes = pgTable("payroll_item_taxes", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  payrollItemId: varchar("payroll_item_id").notNull().references(() => payrollItems.id),
  taxCode: text("tax_code").notNull(),
  taxName: text("tax_name").notNull(),
  taxableWages: numeric("taxable_wages").default("0"),
  rate: numeric("rate").default("0"),
  amount: numeric("amount").default("0"),
  isEmployerPaid: boolean("is_employer_paid").default(false),
  stateCode: text("state_code"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertPayrollItemTaxSchema = createInsertSchema(payrollItemTaxes).omit({ id: true, createdAt: true });
export type PayrollItemTax = typeof payrollItemTaxes.$inferSelect;
export type InsertPayrollItemTax = z.infer<typeof insertPayrollItemTaxSchema>;

/**
 * payroll_tax_snapshots — one row per payroll run capturing engine inputs/outputs.
 * Immutable once written; used for audit comparison and report data sourcing.
 */
export const payrollTaxSnapshots = pgTable("payroll_tax_snapshots", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  payrollRunId: varchar("payroll_run_id").notNull().references(() => payrollRuns.id),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  /** Full JSON of all per-worker inputs and outputs for this run */
  snapshotJson: text("snapshot_json").notNull(),
  engineVersion: text("engine_version").default("1.0.0"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertPayrollTaxSnapshotSchema = createInsertSchema(payrollTaxSnapshots).omit({ id: true, createdAt: true });
export type PayrollTaxSnapshot = typeof payrollTaxSnapshots.$inferSelect;
export type InsertPayrollTaxSnapshot = z.infer<typeof insertPayrollTaxSnapshotSchema>;

/**
 * payroll_overrides — audit log for manual overrides to calculated tax amounts.
 * Every override MUST include a reason. Immutable once written.
 */
export const payrollOverrides = pgTable("payroll_overrides", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  payrollItemId: varchar("payroll_item_id").notNull().references(() => payrollItems.id),
  taxCode: text("tax_code").notNull(),
  originalAmount: numeric("original_amount").notNull(),
  overrideAmount: numeric("override_amount").notNull(),
  reason: text("reason").notNull(),
  overriddenBy: varchar("overridden_by").notNull(),
  overriddenAt: timestamp("overridden_at").defaultNow(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertPayrollOverrideSchema = createInsertSchema(payrollOverrides).omit({ id: true, createdAt: true, overriddenAt: true });
export type PayrollOverride = typeof payrollOverrides.$inferSelect;
export type InsertPayrollOverride = z.infer<typeof insertPayrollOverrideSchema>;

// ── Documenso Signature Requests ─────────────────────────────────────────────
// Tracks per-document signing requests sent to Documenso.
// Each row corresponds to one send-for-signature action on any document type.
export const documensoSignatureRequests = pgTable("documenso_signature_requests", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  documentType: text("document_type").notNull(), // contract | contractor_hub_contract | independent_contractor_agreement | onboarding_packet | proposal_signature
  relatedRecordId: varchar("related_record_id").notNull(),
  companyId: varchar("company_id").references(() => companies.id),
  documensoDocumentId: text("documenso_document_id"),
  status: text("status").notNull().default("draft"), // draft | generated | sent_for_signature | viewed | partially_signed | signed | completed | declined | expired | voided | archived
  signerName: text("signer_name"),
  signerEmail: text("signer_email"),
  sentAt: timestamp("sent_at"),
  viewedAt: timestamp("viewed_at"),
  signedAt: timestamp("signed_at"),
  completedAt: timestamp("completed_at"),
  declinedAt: timestamp("declined_at"),
  expiredAt: timestamp("expired_at"),
  completedPdfFileId: varchar("completed_pdf_file_id"),
  rawResponse: text("raw_response"),
  createdByUserId: varchar("created_by_user_id"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertDocumensoSignatureRequestSchema = createInsertSchema(documensoSignatureRequests).omit({ id: true, createdAt: true, updatedAt: true });
export type DocumensoSignatureRequest = typeof documensoSignatureRequests.$inferSelect;
export type InsertDocumensoSignatureRequest = z.infer<typeof insertDocumensoSignatureRequestSchema>;

// ── Documenso Webhook Events ──────────────────────────────────────────────────
// Immutable event log for all incoming Documenso webhook payloads.
export const documensoWebhookEvents = pgTable("documenso_webhook_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  eventType: text("event_type").notNull(), // document.created | document.sent | document.viewed | document.signed | document.completed | document.declined | document.expired | document.deleted
  documensoDocumentId: text("documenso_document_id"),
  documensoEventId: text("documenso_event_id"),
  payload: text("payload").notNull(),
  signatureValid: boolean("signature_valid").default(false),
  processed: boolean("processed").default(false),
  processingError: text("processing_error"),
  processedAt: timestamp("processed_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertDocumensoWebhookEventSchema = createInsertSchema(documensoWebhookEvents).omit({ id: true, createdAt: true });
export type DocumensoWebhookEvent = typeof documensoWebhookEvents.$inferSelect;
export type InsertDocumensoWebhookEvent = z.infer<typeof insertDocumensoWebhookEventSchema>;

// ── Company User Access ───────────────────────────────────────────────────
// Multi-company access table. One row per (user, company) pair.
// Enables a single user to have different roles/permissions across multiple companies.
export const companyUserAccess = pgTable("company_user_access", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull(),
  companyId: varchar("company_id").notNull(),
  role: text("role").notNull().default("employee"), // employee | contractor | supervisor | manager | admin | owner | vendor
  isDefaultCompany: boolean("is_default_company").notNull().default(false),
  isActive: boolean("is_active").notNull().default(true),
  workerType: text("worker_type").default("employee"),
  permissions: text("permissions"), // JSON blob for company-specific permission overrides
  grantedByUserId: varchar("granted_by_user_id"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertCompanyUserAccessSchema = createInsertSchema(companyUserAccess).omit({ id: true, createdAt: true, updatedAt: true });
export type CompanyUserAccess = typeof companyUserAccess.$inferSelect;
export type InsertCompanyUserAccess = z.infer<typeof insertCompanyUserAccessSchema>;

// ── SaaS identity/onboarding — Phase 1 / PR 1 (migration 0019) ─────────────────
// Additive only. These tables introduce the "one login identity, many
// relationships" model without touching users / workers / customers / the two
// existing company-access tables. See
// docs/saas-identity-onboarding-architecture.md.

/**
 * account_invites — an outstanding invitation to create (or bind) a login
 * account. The invite carries a hashed token only; the raw token lives only in
 * the emailed link. Accepting the invite is what creates the `users` row and
 * lets the invitee set their own password — no admin ever types a password for
 * someone else. `relationship_kind` records what the account is being onboarded
 * as so the accept handler can wire the right links/grants.
 */
export const accountInvites = pgTable("account_invites", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id"), // null only for platform-level invites (not used in PR 1)
  email: text("email").notNull(), // stored lower-cased; the invite is bound to this address
  relationshipKind: text("relationship_kind").notNull().default("employee"), // employee | contractor | vendor | customer_owner | company_owner | platform
  relationshipId: varchar("relationship_id"), // worker_id / vendor_id / customer_id this invite will link on accept
  role: text("role").notNull().default("employee"), // role to grant on the resulting users row
  tokenHash: text("token_hash").notNull(), // sha256(rawToken) — raw token is never stored
  status: text("status").notNull().default("pending"), // pending | accepted | revoked | expired
  invitedByUserId: varchar("invited_by_user_id"),
  invitedUserId: varchar("invited_user_id"), // set once the users row exists (accept, or link-to-existing)
  expiresAt: timestamp("expires_at").notNull(),
  acceptedAt: timestamp("accepted_at"),
  revokedAt: timestamp("revoked_at"),
  lastSentAt: timestamp("last_sent_at").defaultNow(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertAccountInviteSchema = createInsertSchema(accountInvites).omit({ id: true, createdAt: true });
export type AccountInvite = typeof accountInvites.$inferSelect;
export type InsertAccountInvite = z.infer<typeof insertAccountInviteSchema>;

/**
 * identity_links — the backing table for the shared identity resolver. One
 * `users` row ⇄ many domain relationships (worker / vendor / customer / person),
 * without duplicating the email onto each. Email matching that produces a link
 * is always deterministic and company/tenant-scoped; a conflicting email
 * creates a `pending_review` row instead of silently merging. Never matched on
 * name.
 */
export const identityLinks = pgTable("identity_links", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  subjectType: text("subject_type").notNull(), // worker | vendor | customer | person
  subjectId: varchar("subject_id").notNull(),
  companyId: varchar("company_id"),
  tenantId: varchar("tenant_id"),
  linkStatus: text("link_status").notNull().default("active"), // active | pending_review | revoked
  verifiedEmail: text("verified_email"), // lower-cased email the link was established on
  linkedByUserId: varchar("linked_by_user_id"),
  reviewReason: text("review_reason"), // why this needs admin review (e.g. conflicting emails)
  createdAt: timestamp("created_at").defaultNow(),
  revokedAt: timestamp("revoked_at"),
});

export const insertIdentityLinkSchema = createInsertSchema(identityLinks).omit({ id: true, createdAt: true });
export type IdentityLink = typeof identityLinks.$inferSelect;
export type InsertIdentityLink = z.infer<typeof insertIdentityLinkSchema>;

/**
 * contractor_access_requests — PR 2 (migration 0020). A contractor's public
 * request to be given logged-in Contractor Hub access. Public submission only
 * ever creates a `pending` row — never a login account. A company admin/manager
 * reviews and approves (→ create/link the contractor worker + an account_invite
 * from the PR 1 system) or rejects (→ status + reason, row kept). Additive; no
 * changes to workers / users / the invite tables.
 */
export const contractorAccessRequests = pgTable("contractor_access_requests", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  /** Set once an admin claims/approves the request for their company; null while unassigned. */
  companyId: varchar("company_id"),
  email: text("email").notNull(), // stored lower-cased
  firstName: text("first_name").notNull(),
  lastName: text("last_name").notNull(),
  phone: text("phone"),
  businessName: text("business_name"),
  tradeType: text("trade_type"),
  licenseNumber: text("license_number"),
  /** Free-text: which company/client the contractor believes they're requesting access to. */
  requestedCompanyHint: text("requested_company_hint"),
  message: text("message"),
  status: text("status").notNull().default("pending"), // pending | approved | rejected | withdrawn
  reviewedByUserId: varchar("reviewed_by_user_id"),
  reviewedAt: timestamp("reviewed_at"),
  rejectionReason: text("rejection_reason"),
  /** Populated on approval. */
  createdWorkerId: varchar("created_worker_id"),
  accountInviteId: varchar("account_invite_id"),
  /** Set when approval links to an already-existing login account instead of inviting. */
  linkedUserId: varchar("linked_user_id"),
  reviewNote: text("review_note"), // e.g. "cross-company — manual review" ambiguity marker
  sourceIp: text("source_ip"),
  userAgent: text("user_agent"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertContractorAccessRequestSchema = createInsertSchema(contractorAccessRequests).omit({ id: true, createdAt: true, updatedAt: true });
export type ContractorAccessRequest = typeof contractorAccessRequests.$inferSelect;
export type InsertContractorAccessRequest = z.infer<typeof insertContractorAccessRequestSchema>;

// ── Vendor portal — PR 3 (migration 0021) ────────────────────────────────────
// Additive only. Vendors are a FIRST-CLASS entity — NOT `customers` (customers
// are SaaS tenants/AR; vendors are AP payees/service providers). Portal login
// is the PR 1 account_invites + identity_links system (subject_type='vendor');
// no separate access table is needed. Invoice/W-9 uploads create REVIEWABLE
// records only — no ledger / check / payment side effects in PR 3.
//
// Scoping keys (`company_id`, `vendor_id`) are plain `varchar` with no FK
// constraint — matching the recent-table convention in this repo
// (`contractor_documents`, `contractor_access_requests`, `account_invites`).
// Every query in server/identity/vendors.ts is explicitly company/vendor-scoped.

export const vendors = pgTable("vendors", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull(),
  businessName: text("business_name").notNull(),
  contactName: text("contact_name"),
  email: text("email"), // stored lower-cased; the address a portal invite is sent to
  phone: text("phone"),
  address: text("address"),
  city: text("city"),
  state: text("state"),
  zip: text("zip"),
  taxId: text("tax_id"),
  serviceType: text("service_type"),
  notes: text("notes"),
  status: text("status").notNull().default("active"), // active | inactive
  createdByUserId: varchar("created_by_user_id"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertVendorSchema = createInsertSchema(vendors).omit({ id: true, createdAt: true, updatedAt: true });
export type Vendor = typeof vendors.$inferSelect;
export type InsertVendor = z.infer<typeof insertVendorSchema>;

/** Vendor-uploaded tax / compliance files (W-9, insurance certs, …). Mirrors contractor_documents. */
export const vendorDocuments = pgTable("vendor_documents", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  vendorId: varchar("vendor_id").notNull(),
  companyId: varchar("company_id").notNull(),
  documentType: text("document_type").notNull().default("w9"), // w9 | tax | insurance | license | other
  fileName: text("file_name").notNull(),
  fileUrl: text("file_url").notNull(),
  fileSize: integer("file_size"),
  mimeType: text("mime_type"),
  notes: text("notes"), // the vendor's own note on upload — never overwritten by a review
  status: text("status").notNull().default("received"), // received | approved | rejected
  reviewNote: text("review_note"),
  reviewedByUserId: varchar("reviewed_by_user_id"),
  reviewedAt: timestamp("reviewed_at"),
  uploadedByUserId: varchar("uploaded_by_user_id").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertVendorDocumentSchema = createInsertSchema(vendorDocuments).omit({ id: true, createdAt: true });
export type VendorDocument = typeof vendorDocuments.$inferSelect;
export type InsertVendorDocument = z.infer<typeof insertVendorDocumentSchema>;

/**
 * Vendor-submitted invoices. A submission is a REVIEWABLE record — never a
 * payment. `status` in PR 3 is only submitted | approved | rejected | needs_info;
 * no check/ledger/expense-payment row is created here.
 */
export const vendorInvoices = pgTable("vendor_invoices", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  vendorId: varchar("vendor_id").notNull(),
  companyId: varchar("company_id").notNull(),
  invoiceNumber: text("invoice_number"),
  amount: numeric("amount"),
  currency: text("currency").default("USD"),
  invoiceDate: date("invoice_date"),
  dueDate: date("due_date"),
  description: text("description"),
  status: text("status").notNull().default("submitted"), // submitted | approved | rejected | needs_info
  fileName: text("file_name"),
  fileUrl: text("file_url"),
  fileSize: integer("file_size"),
  mimeType: text("mime_type"),
  submittedByUserId: varchar("submitted_by_user_id"),
  reviewedByUserId: varchar("reviewed_by_user_id"),
  reviewedAt: timestamp("reviewed_at"),
  reviewNote: text("review_note"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertVendorInvoiceSchema = createInsertSchema(vendorInvoices).omit({ id: true, createdAt: true, updatedAt: true });
export type VendorInvoice = typeof vendorInvoices.$inferSelect;
export type InsertVendorInvoice = z.infer<typeof insertVendorInvoiceSchema>;

// ── Tenant licenses — PR 4 (migration 0022) ──────────────────────────────────
// Additive structured license/trial record + append-only audit trail.
//
// This is NOT the enforcement source of truth. `companies.subscription_status`
// / `trial_start` / `trial_end` / `billing_active` / `grace_period_*` /
// `gate_override_reason`, read by server/tenant-enforcement.ts `checkTenantGate()`
// and the `requireActiveSubscription` middleware, remain authoritative and are
// unchanged by PR 4. `tenant_licenses` adds a normalized status vocabulary, an
// explicit plan/type, a trial window, and a who-changed-what history that the
// scattered `companies` columns never captured.
//
// A company with NO `tenant_licenses` row resolves exactly as it does today
// (server/licensing/license-resolver.ts falls back to the `companies` gate
// columns, then to a safe legacy-active default). A missing row never blocks.
//
// Scoping keys (`company_id`, `tenant_id`) are plain `varchar` with no FK
// constraint — matching the recent-table convention (`vendors`,
// `contractor_access_requests`, `account_invites`).
export const tenantLicenses = pgTable("tenant_licenses", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull(), // unique — at most one license per company
  tenantId: varchar("tenant_id"),
  planType: text("plan_type").notNull().default("starter"),
  // trialing | active | expired | suspended | cancelled | inactive
  status: text("status").notNull().default("active"),
  trialStart: timestamp("trial_start"),
  trialEnd: timestamp("trial_end"),
  currentPeriodStart: timestamp("current_period_start"),
  currentPeriodEnd: timestamp("current_period_end"),
  // legacy_backfill | trial_signup | admin | system
  source: text("source").notNull().default("system"),
  externalRef: text("external_ref"), // reserved; unused in PR 4 (no billing-processor integration)
  notes: text("notes"),
  statusReason: text("status_reason"),
  statusChangedAt: timestamp("status_changed_at"),
  statusChangedByUserId: varchar("status_changed_by_user_id"),
  createdByUserId: varchar("created_by_user_id"),
  updatedByUserId: varchar("updated_by_user_id"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertTenantLicenseSchema = createInsertSchema(tenantLicenses).omit({ id: true, createdAt: true, updatedAt: true });
export type TenantLicense = typeof tenantLicenses.$inferSelect;
export type InsertTenantLicense = z.infer<typeof insertTenantLicenseSchema>;

/** Append-only audit of every license change (who / when / from → to / why). */
export const tenantLicenseEvents = pgTable("tenant_license_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  licenseId: varchar("license_id"),
  companyId: varchar("company_id").notNull(),
  // created | status_changed | plan_changed | updated | trial_resolved
  eventType: text("event_type").notNull(),
  fromStatus: text("from_status"),
  toStatus: text("to_status"),
  fromPlan: text("from_plan"),
  toPlan: text("to_plan"),
  reason: text("reason"),
  actorUserId: text("actor_user_id"),
  actorRole: text("actor_role"),
  metadata: text("metadata"), // JSON string
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertTenantLicenseEventSchema = createInsertSchema(tenantLicenseEvents).omit({ id: true, createdAt: true });
export type TenantLicenseEvent = typeof tenantLicenseEvents.$inferSelect;
export type InsertTenantLicenseEvent = z.infer<typeof insertTenantLicenseEventSchema>;

// ── Job board (migration 0029) ────────────────────────────────────────────
// Columns mirror migrations/0029_job_board.sql. CHECK constraints, partial
// unique indexes, the classification guard triggers and the audit-immutability
// triggers live in that SQL file only (same convention as
// contractor_access_requests / 0020).
//
// One posting model (job_posts) with two physically separate submission paths:
//   contractor postings → contractor_job_bids (→ contractor_proposals on award)
//   employee postings   → employment_applications (hiring only; no proposal,
//                          contract, invoice or contractor-payment linkage)
export const jobPosts = pgTable("job_posts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId: varchar("tenant_id"),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  createdByUserId: varchar("created_by_user_id").notNull(),
  workerClassification: text("worker_classification").notNull(), // contractor | employee (frozen after publish)
  opportunityType: text("opportunity_type").notNull(), // project | recurring_work | position (employee only)
  scheduleType: text("schedule_type").notNull(), // one_time | recurring | part_time | full_time
  employmentType: text("employment_type"), // part_time | full_time — employee postings only
  durationType: text("duration_type").notNull().default("fixed_term"), // fixed_term | ongoing
  hoursPerWeekMin: numeric("hours_per_week_min", { precision: 5, scale: 2 }),
  hoursPerWeekMax: numeric("hours_per_week_max", { precision: 5, scale: 2 }),
  classificationDeclaredByUserId: varchar("classification_declared_by_user_id").notNull(),
  classificationDeclaredAt: timestamp("classification_declared_at").notNull().defaultNow(),
  classificationIndicators: jsonb("classification_indicators").notNull().default(sql`'[]'::jsonb`),
  classificationAcknowledgedByUserId: varchar("classification_acknowledged_by_user_id"),
  classificationAcknowledgedAt: timestamp("classification_acknowledged_at"),
  title: text("title").notNull(),
  summary: text("summary"),
  scopeOfWork: text("scope_of_work"),
  requirements: text("requirements"),
  deliverables: text("deliverables"),
  requiredSkills: jsonb("required_skills").notNull().default(sql`'[]'::jsonb`),
  experienceRequirements: text("experience_requirements"),
  workLocationType: text("work_location_type").notNull().default("onsite"), // onsite | remote | hybrid
  locationText: text("location_text"),
  recurrenceFrequency: text("recurrence_frequency"), // weekly | biweekly | monthly | quarterly | custom
  recurrenceDescription: text("recurrence_description"),
  startDate: date("start_date"),
  endDate: date("end_date"),
  applicationDeadline: timestamp("application_deadline"),
  compensationType: text("compensation_type").notNull().default("undisclosed"), // fixed_bid | hourly | salary | range | undisclosed
  compensationMin: numeric("compensation_min", { precision: 14, scale: 2 }),
  compensationMax: numeric("compensation_max", { precision: 14, scale: 2 }),
  currency: text("currency").notNull().default("USD"),
  paymentTerms: text("payment_terms"),
  numberOfOpenings: integer("number_of_openings"), // null = unlimited (recurring work only)
  filledCount: integer("filled_count").notNull().default(0),
  visibility: text("visibility").notNull().default("all_eligible"), // all_eligible | invited_only | selected_groups
  eligibleGroups: jsonb("eligible_groups").notNull().default(sql`'[]'::jsonb`),
  costJobId: varchar("cost_job_id"), // optional cost-accounting jobs.id, copied to the awarded proposal's job_id
  // Public board (migration 0030). NULL public_visibility = access_required (fail closed).
  contractorAudience: text("contractor_audience").notNull().default("tenant"), // company | tenant
  publicVisibility: text("public_visibility"), // public | access_required | invite_only
  publicDescription: text("public_description"),
  publicShowCompensation: boolean("public_show_compensation"),
  status: text("status").notNull().default("draft"), // draft | published | paused | closed | archived
  closeReason: text("close_reason"),
  publishedAt: timestamp("published_at"),
  closedAt: timestamp("closed_at"),
  archivedAt: timestamp("archived_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});
export type JobPost = typeof jobPosts.$inferSelect;

export const jobPostEvents = pgTable("job_post_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId: varchar("tenant_id"),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  jobPostId: varchar("job_post_id").notNull().references(() => jobPosts.id),
  eventType: text("event_type").notNull(),
  oldStatus: text("old_status"),
  newStatus: text("new_status"),
  actorUserId: varchar("actor_user_id"),
  actorWorkerId: varchar("actor_worker_id"),
  details: jsonb("details"),
  createdAt: timestamp("created_at").defaultNow(),
});

// ── Contractor path ──
export const contractorJobBids = pgTable("contractor_job_bids", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId: varchar("tenant_id"),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  jobPostId: varchar("job_post_id").notNull().references(() => jobPosts.id),
  contractorId: varchar("contractor_id").notNull().references(() => workers.id),
  submittedByUserId: varchar("submitted_by_user_id"),
  status: text("status").notNull().default("draft"),
  coverMessage: text("cover_message"),
  scopeAndDeliverables: text("scope_and_deliverables"),
  proposedAmount: numeric("proposed_amount", { precision: 14, scale: 2 }),
  rateType: text("rate_type"), // fixed | hourly | recurring | custom
  hourlyRate: numeric("hourly_rate", { precision: 14, scale: 2 }),
  estimatedHours: numeric("estimated_hours", { precision: 10, scale: 2 }),
  proposedSchedule: text("proposed_schedule"),
  availability: text("availability"),
  estimatedStartDate: date("estimated_start_date"),
  estimatedCompletionDate: date("estimated_completion_date"),
  recurrenceTerms: text("recurrence_terms"),
  assumptions: text("assumptions"),
  exclusions: text("exclusions"),
  revisionNumber: integer("revision_number").notNull().default(0),
  revisionRequestNote: text("revision_request_note"),
  rejectionReason: text("rejection_reason"),
  submittedAt: timestamp("submitted_at"),
  withdrawnAt: timestamp("withdrawn_at"),
  reviewedAt: timestamp("reviewed_at"),
  reviewedByUserId: varchar("reviewed_by_user_id"),
  awardedAt: timestamp("awarded_at"),
  awardedByUserId: varchar("awarded_by_user_id"),
  awardIdempotencyKey: text("award_idempotency_key"),
  convertedProposalId: varchar("converted_proposal_id"),
  convertedContractId: varchar("converted_contract_id"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});
export type ContractorJobBid = typeof contractorJobBids.$inferSelect;

export const contractorJobBidVersions = pgTable("contractor_job_bid_versions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId: varchar("tenant_id"),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  jobPostId: varchar("job_post_id").notNull().references(() => jobPosts.id),
  bidId: varchar("bid_id").notNull().references(() => contractorJobBids.id),
  revisionNumber: integer("revision_number").notNull(),
  snapshot: jsonb("snapshot").notNull(),
  createdByUserId: varchar("created_by_user_id"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const contractorJobBidEvents = pgTable("contractor_job_bid_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId: varchar("tenant_id"),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  jobPostId: varchar("job_post_id").notNull().references(() => jobPosts.id),
  bidId: varchar("bid_id").notNull().references(() => contractorJobBids.id),
  eventType: text("event_type").notNull(),
  oldStatus: text("old_status"),
  newStatus: text("new_status"),
  actorUserId: varchar("actor_user_id"),
  actorWorkerId: varchar("actor_worker_id"),
  details: jsonb("details"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const contractorJobInvitations = pgTable("contractor_job_invitations", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId: varchar("tenant_id"),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  jobPostId: varchar("job_post_id").notNull().references(() => jobPosts.id),
  contractorId: varchar("contractor_id").notNull().references(() => workers.id),
  invitedByUserId: varchar("invited_by_user_id").notNull(),
  status: text("status").notNull().default("invited"), // invited | revoked
  invitedAt: timestamp("invited_at").defaultNow(),
  revokedAt: timestamp("revoked_at"),
  revokedByUserId: varchar("revoked_by_user_id"),
});

export const contractorJobQuestions = pgTable("contractor_job_questions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId: varchar("tenant_id"),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  jobPostId: varchar("job_post_id").notNull().references(() => jobPosts.id),
  contractorId: varchar("contractor_id").notNull().references(() => workers.id),
  askedByUserId: varchar("asked_by_user_id").notNull(),
  question: text("question").notNull(),
  answer: text("answer"),
  answeredByUserId: varchar("answered_by_user_id"),
  answeredAt: timestamp("answered_at"),
  isPublic: boolean("is_public").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

/** Posting files and contractor-bid files. Employee application documents are NOT stored here. */
export const jobPostAttachments = pgTable("job_post_attachments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId: varchar("tenant_id"),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  jobPostId: varchar("job_post_id").notNull().references(() => jobPosts.id),
  bidId: varchar("bid_id").references(() => contractorJobBids.id),
  storageKey: text("storage_key").notNull(), // relative key under PRIVATE_STORAGE_DIR — never /uploads
  fileName: text("file_name").notNull(),
  contentType: text("content_type"),
  fileSize: integer("file_size"),
  uploadedByUserId: varchar("uploaded_by_user_id").notNull(),
  uploadedByWorkerId: varchar("uploaded_by_worker_id"),
  removedAt: timestamp("removed_at"),
  removedByUserId: varchar("removed_by_user_id"),
  createdAt: timestamp("created_at").defaultNow(),
});

// ── Employee path ──
export const jobScreeningQuestions = pgTable("job_screening_questions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId: varchar("tenant_id"),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  jobPostId: varchar("job_post_id").notNull().references(() => jobPosts.id),
  prompt: text("prompt").notNull(),
  answerType: text("answer_type").notNull().default("text"), // text | yes_no | choice | number
  options: jsonb("options").notNull().default(sql`'[]'::jsonb`),
  required: boolean("required").notNull().default(false),
  position: integer("position").notNull().default(0),
  createdByUserId: varchar("created_by_user_id").notNull(),
  archivedAt: timestamp("archived_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const employmentApplications = pgTable("employment_applications", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId: varchar("tenant_id"),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  jobPostId: varchar("job_post_id").notNull().references(() => jobPosts.id),
  applicantUserId: varchar("applicant_user_id").notNull(),
  applicantWorkerId: varchar("applicant_worker_id").references(() => workers.id),
  status: text("status").notNull().default("draft"), // draft | submitted | under_review | interviewing | offer_extended | hired | rejected | withdrawn
  coverMessage: text("cover_message"),
  availability: text("availability"),
  desiredCompensation: text("desired_compensation"),
  qualifications: text("qualifications"),
  consentVersion: text("consent_version"),
  consentAcceptedAt: timestamp("consent_accepted_at"),
  acknowledgements: jsonb("acknowledgements").notNull().default(sql`'{}'::jsonb`),
  submittedAt: timestamp("submitted_at"),
  withdrawnAt: timestamp("withdrawn_at"),
  reviewedAt: timestamp("reviewed_at"),
  reviewedByUserId: varchar("reviewed_by_user_id"),
  rejectionReason: text("rejection_reason"),
  hiredAt: timestamp("hired_at"),
  hiredByUserId: varchar("hired_by_user_id"),
  convertedWorkerId: varchar("converted_worker_id").references(() => workers.id),
  convertedWorkerType: text("converted_worker_type"), // always 'employee' when set
  convertedAt: timestamp("converted_at"),
  convertedByUserId: varchar("converted_by_user_id"),
  applicantId: varchar("applicant_id").references(() => jobApplicants.id), // migration 0030
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});
export type EmploymentApplication = typeof employmentApplications.$inferSelect;

export const employmentApplicationAnswers = pgTable("employment_application_answers", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId: varchar("tenant_id"),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  applicationId: varchar("application_id").notNull().references(() => employmentApplications.id),
  questionId: varchar("question_id").notNull().references(() => jobScreeningQuestions.id),
  questionPrompt: text("question_prompt").notNull(),
  answer: text("answer"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const employmentApplicationEvents = pgTable("employment_application_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId: varchar("tenant_id"),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  jobPostId: varchar("job_post_id").notNull().references(() => jobPosts.id),
  applicationId: varchar("application_id").notNull().references(() => employmentApplications.id),
  eventType: text("event_type").notNull(),
  oldStatus: text("old_status"),
  newStatus: text("new_status"),
  actorUserId: varchar("actor_user_id"),
  details: jsonb("details"),
  createdAt: timestamp("created_at").defaultNow(),
});

/** Private HR records (résumé/CV etc.) — stored under PRIVATE_HR_STORAGE_DIR, never /uploads. */
export const employmentApplicationDocuments = pgTable("employment_application_documents", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId: varchar("tenant_id"),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  jobPostId: varchar("job_post_id").notNull().references(() => jobPosts.id),
  applicationId: varchar("application_id").notNull().references(() => employmentApplications.id),
  documentType: text("document_type").notNull().default("resume"), // resume | cover_letter | certification | other
  storageKey: text("storage_key").notNull(),
  fileName: text("file_name").notNull(),
  contentType: text("content_type"),
  fileSize: integer("file_size"),
  uploadedByUserId: varchar("uploaded_by_user_id").notNull(),
  removedAt: timestamp("removed_at"),
  removedByUserId: varchar("removed_by_user_id"),
  createdAt: timestamp("created_at").defaultNow(),
});

// ── Job board public discovery + applicant access (migration 0030) ─────────
// Columns mirror migrations/0030_job_board_public_access.sql; CHECKs, partial
// unique indexes and triggers live in that SQL file only. The discovery code
// is stored only as a SHA-256 lookup hash; invitation tokens only as hashes.
export const jobBoardSettings = pgTable("job_board_settings", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId: varchar("tenant_id").notNull(),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  boardEnabled: boolean("board_enabled").notNull().default(false),
  codeLookupHash: text("code_lookup_hash"),
  codeHint: text("code_hint"),
  codeRotatedAt: timestamp("code_rotated_at"),
  displayName: text("display_name"),
  tagline: text("tagline"),
  brandColor: text("brand_color"),
  acceptContractorRequests: boolean("accept_contractor_requests").notNull().default(false),
  acceptApplicantRequests: boolean("accept_applicant_requests").notNull().default(false),
  updatedByUserId: varchar("updated_by_user_id"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

/** Limited applicant identity (users.role = 'applicant'). Never a worker, contractor or employee record. */
export const jobApplicants = pgTable("job_applicants", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId: varchar("tenant_id").notNull(),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  userId: varchar("user_id"),
  emailNormalized: text("email_normalized").notNull(),
  firstName: text("first_name"),
  lastName: text("last_name"),
  status: text("status").notNull().default("pending_activation"), // pending_activation | active | disabled
  emailVerifiedAt: timestamp("email_verified_at"),
  activatedAt: timestamp("activated_at"),
  disabledAt: timestamp("disabled_at"),
  disabledReason: text("disabled_reason"),
  createdFromRequestId: varchar("created_from_request_id"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const jobBoardAccessRequests = pgTable("job_board_access_requests", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId: varchar("tenant_id").notNull(),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  requestKind: text("request_kind").notNull(), // contractor | applicant
  jobPostId: varchar("job_post_id").references(() => jobPosts.id),
  emailNormalized: text("email_normalized").notNull(),
  firstName: text("first_name").notNull(),
  lastName: text("last_name").notNull(),
  phone: text("phone"),
  message: text("message"),
  status: text("status").notNull().default("pending"), // pending | approved | denied | withdrawn | expired
  reviewedByUserId: varchar("reviewed_by_user_id"),
  reviewedAt: timestamp("reviewed_at"),
  decisionNote: text("decision_note"),
  applicantId: varchar("applicant_id").references(() => jobApplicants.id),
  contractorAccessRequestId: varchar("contractor_access_request_id"),
  sourceIpHash: text("source_ip_hash"),
  userAgent: text("user_agent"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const jobBoardInvitations = pgTable("job_board_invitations", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId: varchar("tenant_id").notNull(),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  purpose: text("purpose").notNull(), // applicant_activation | posting_invitation
  accessRequestId: varchar("access_request_id").references(() => jobBoardAccessRequests.id),
  applicantId: varchar("applicant_id").references(() => jobApplicants.id),
  jobPostId: varchar("job_post_id").references(() => jobPosts.id),
  emailNormalized: text("email_normalized").notNull(),
  tokenHash: text("token_hash").notNull(), // sha256 hex; plaintext never stored
  expiresAt: timestamp("expires_at").notNull(),
  consumedAt: timestamp("consumed_at"),
  revokedAt: timestamp("revoked_at"),
  revokedByUserId: varchar("revoked_by_user_id"),
  createdByUserId: varchar("created_by_user_id"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const jobPostAccessGrants = pgTable("job_post_access_grants", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId: varchar("tenant_id").notNull(),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  jobPostId: varchar("job_post_id").notNull().references(() => jobPosts.id),
  applicantId: varchar("applicant_id").notNull().references(() => jobApplicants.id),
  grantSource: text("grant_source").notNull(), // access_approval | invitation
  grantedByUserId: varchar("granted_by_user_id"),
  grantedAt: timestamp("granted_at").defaultNow(),
  revokedAt: timestamp("revoked_at"),
  revokedByUserId: varchar("revoked_by_user_id"),
});

/** Platform-wide settings (migration 0039). A missing trial_length_days row means 30 days. */
export const platformSettings = pgTable("platform_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  updatedBy: varchar("updated_by"),
});

/** Self-hosted AI switches (migration 0040). subject_id is "platform" or a company id. */
export const aiControls = pgTable("ai_controls", {
  subjectId: varchar("subject_id").primaryKey(),
  scope: text("scope").notNull(),
  enabled: boolean("enabled").notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  updatedBy: varchar("updated_by"),
});

export const jobBoardAccessEvents = pgTable("job_board_access_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId: varchar("tenant_id").notNull(),
  companyId: varchar("company_id").notNull().references(() => companies.id),
  eventType: text("event_type").notNull(),
  accessRequestId: varchar("access_request_id").references(() => jobBoardAccessRequests.id),
  applicantId: varchar("applicant_id").references(() => jobApplicants.id),
  invitationId: varchar("invitation_id").references(() => jobBoardInvitations.id),
  jobPostId: varchar("job_post_id").references(() => jobPosts.id),
  actorUserId: varchar("actor_user_id"),
  details: jsonb("details"),
  createdAt: timestamp("created_at").defaultNow(),
});
