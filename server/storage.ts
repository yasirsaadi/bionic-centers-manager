import { owedOf } from "@shared/physio_unattended";
import { loadPhysioUnattended, type PatientUnattended } from "./physio_debt";
import { BALANCE_ONLY_COST_SOURCE } from "@shared/cost_ledger";
import { sortBranchesForDisplay } from "@shared/branch_order";
import { db } from "./db";
import { notePaymentAmount } from "./payments/big_payment_notice";
import { currentPaymentActorId } from "./payments/payment_actor";
import { qiCardForNewPayment } from "./qi_cards/store";
import { noteSessionSeries } from "./patient_portal/series_notice";
import { armingStatesTx, rearmAppointmentsTx } from "./patient_portal/reminder_arms";
import { portalNow } from "./patient_portal/store";
import { notePortalInvite } from "./patient_portal/invite_notice";
import { notifyOrderAssigned, notifyPaymentReceived, notifyPaymentCorrectionDecided } from "./staff_telegram/notify";
import { holdAssignmentIfOverCapTx } from "./manufacturing/late_cap";
import { correctionChangeLines } from "@shared/payment_correction_access";
import { recordAttendanceVisitTx } from "./visits/attendance";
import { devicePurchaseReason } from "@shared/attendance";
import {
  patients, payments, documents, visits, branches, users, customStats, expenses, installmentPlans, invoices, invoiceItems, vendors, purchases,
  anomalyDecisions, aiMemoryNotes, followUpCalls, auditLog, journalLines,
  prostheticWorkOrders, prostheticWorkHistory, prostheticReworkEvents, socketRemakeRequests, supervisorActionRequests,
  patientCases,
  patientDeviceEpisodes, type PatientCase,
  systemSettings, branchPasswords, branchSettings, systemUsers, treatmentPlans, physioPlans, physioPlanSessions, physioPlanSuggestions, physioAssessments,
  surveyTemplates, surveyQuestions, surveyResponses, surveyAnswers,
  type Patient, type InsertPatient,
  type Payment, type InsertPayment,
  type Document, type InsertDocument,
  type Visit, type InsertVisit,
  type Branch, type InsertBranch,
  type CustomStat, type InsertCustomStat,
  type Expense, type InsertExpense,
  type InstallmentPlan, type InsertInstallmentPlan,
  type Invoice, type InsertInvoice,
  type InvoiceItem, type InsertInvoiceItem,
  type Vendor, type InsertVendor,
  type Purchase, type InsertPurchase,
  type AnomalyDecision, type InsertAnomalyDecision,
  type AiMemoryNote, type InsertAiMemoryNote,
  type FollowUpCall, type InsertFollowUpCall,
  type SystemSetting, type BranchPassword, type BranchSetting, type InsertBranchSetting,
  type SystemUser, type InsertSystemUser,
  type TreatmentPlan, type InsertTreatmentPlan,
  type SurveyTemplate, type InsertSurveyTemplate,
  type SurveyQuestion, type InsertSurveyQuestion,
  type SurveyResponse, type InsertSurveyResponse,
  type SurveyAnswer, type InsertSurveyAnswer,
  medicalExams, medicalExamAddenda, medicalExamRevisions, medicalExamCancellations, physioExamRedFlagReviews, physioAgentJobs, physioExamDrafts, physioExamAttachments, physioAiAccessRequests, physioPlanVersions, patientAppointments, patientInbox,
  costEntries, patientEvents, patientContacts, patientLinkTokens,
  patientNotificationDeliveries,
  pendingServiceCharges, pendingServiceChargeEvents, patientCodeAliases,
  patientBranchAccess,
  financialCorrectionRequests,
  patientRefundRequests,
} from "@shared/schema";
import { eq, desc, and, sum, or, isNull, isNotNull, gte, lte, sql, inArray } from "drizzle-orm";
//  **المريضُ الفعّال — تعريفٌ واحد** (ترحيل ٠٦٨). الشرحُ في الملفّ نفسِه.
import { activePatientDrizzle, belongsToActivePatientSql } from "./patients/active_patient";
import { PATIENT_IN_TRASH_ERROR } from "@shared/patient_trash";
import { wantedServices } from "@shared/case_signals";
import { mergePhysioPlan, describePhysioPlan, physioSessionsEnterPlan, physioPlanKeyForPayment, PHYSIO_KNOWN_TREATMENT_TYPES, type PhysioPlanEntry } from "@shared/pricing";
import { resolveCaseIdFrom, caseTypeOfPaymentTag } from "@shared/payment_case";
import { normalizePhone, DEFAULT_PHONE_COUNTRY } from "@shared/phone";
//  منعُ تكرار التسجيل — بالاسم عند الإنشاء وحده، وبالهاتف عند الإنشاء
//  والتعديل معاً. الشرحُ الكامل في الملفّ نفسِه.
import { assertNameAvailableForRegistration, assertPhoneAvailable } from "./patients/duplicate_guard";
import type { SharedPhoneConfirm } from "@shared/shared_phone";
//  واتساب: جهةُ الاتصال وترحيبُ التسجيل — **قاعدةُ بياناتٍ فقط، ولا شبكة**.
import {
  registerWhatsappWelcome, ensureWhatsappContact, revokeWhatsappContacts,
} from "./patient_notifications/registration";
import { FIRST_STAGE, SERVICE_TYPE_LABELS } from "@shared/manufacturing";
import { recordOrderCreatedEvent } from "./manufacturing/events";
import { effectiveExamForEpisode, deviceSpecsFromPrescription, hasAnySpec } from "./medical/episode_prescription";
import { prostheticTypeText } from "@shared/limb_specs";
import type { DbTransaction as DbTransactionLike } from "./events/store";
import { mergeContactsInto } from "./patient_contacts/store";
import { aliasCodesOnMerge } from "./patient_code/store";
import {
  lockCaseAndReadOpenEpisode, lockCaseAndReadExactEpisode,
  markEpisodeInManufacturing,
  startEpisodeManufacturingTx, setEpisodeAgreedCostTx,
  resolveDeviceTargetTx, markEpisodeSoldReadyTx,
  DeviceEpisodeError, type LockedEpisode,
} from "./device_episodes/store";
import { needsExpertOrder } from "@shared/part_sale";
import {
  classifyCaseDisposal, disposeCaseScaffolding,
  CaseDisposalBlockedError, type CaseScaffolding,
} from "./patient_cases/disposal";
import { ensureCaseTx } from "./patient_cases/reopen";
import { routeNewCaseBranchTx } from "./patients/department_home";
import { noteCaseReopened } from "./patient_cases/reopen_notice";
import { TERMINAL_STATUS_SQL_LIST } from "@shared/followup";
import { noExamSaleRefusal, FULL_DEVICE } from "@shared/prosthetic_parts";
import {
  computeScore, mergeTargets, PERFORMANCE_TARGETS_KEY,
  type PerformanceTargets, type RoleTarget, type ScoreBreakdown,
} from "./performance/config";
import { rollups } from "@shared/service_taxonomy";

// Did a payment's service tag really change? null / undefined / "" are the
// same "untagged" identity — the edit dialogs always send the field, so an
// unchanged select must not count as a change.
function tagChanged(before: string | null | undefined, after: string | null | undefined): boolean {
  const norm = (v: string | null | undefined) => (v && v.trim() !== "" ? v.trim() : null);
  return norm(before) !== norm(after);
}

// Thrown when تخصيص is attempted while the patient already has an open order
// for the same service. Routes map it to 409.
export class ActiveAssignmentError extends Error {
  constructor() { super("active order exists for this service"); this.name = "ActiveAssignmentError"; }
}

// One row of the employee-accuracy panel. Numbers come from a mix of
// row-level createdBy attribution and the audit_log table.
export interface EmployeeAccuracyRow {
  createdBy: string;
  displayName: string;
  role: string | null;
  branchId: number | null;
  expenseCount: number;
  expenseTotal: number;
  invoiceCount: number;
  invoiceTotal: number;
  purchaseCount: number;
  purchaseTotal: number;
  // Reception-side activity counted from audit_log (the patients,
  // visits, and payments tables don't carry a createdBy column).
  patientCreateCount: number;
  visitCreateCount: number;
  paymentCreateCount: number;
  // Sum of all create events (expenses + invoices + purchases +
  // patients + visits + payments). Computed for scoring; must be
  // returned so the accuracy panel's "إجمالي الإدخالات" box isn't blank.
  totalEntries: number;
  anomalyDecisionsCount: number;
  editCount: number;
  deleteCount: number;
  loginCount: number;
  // Monthly performance signals (calendar-month, target-based scoring).
  activeDays: number;         // distinct Baghdad days with any audit action
  followUpsCount: number;     // follow-up calls logged by the user
  patientsCreated: number;    // patients this user created in the month
  patientsComplete: number;   // of those, how many have a phone filled
  lastActivityAt: string | null;
  score: number;
  // Per-dimension breakdown (points out of 100, achievement ratio, and the
  // role target used) so the panel can show progress vs target.
  breakdown: ScoreBreakdown;
  target: RoleTarget;
}

interface EmployeeAccuracyAccum {
  expenseCount: number;
  expenseTotal: number;
  invoiceCount: number;
  invoiceTotal: number;
  purchaseCount: number;
  purchaseTotal: number;
  patientCreateCount: number;
  visitCreateCount: number;
  paymentCreateCount: number;
  anomalyDecisionsCount: number;
  editCount: number;
  deleteCount: number;
  loginCount: number;
  lastActivityAt: Date | null;
}

/**
 *  ══ البند ١٣ (§4.bd) — **يومُ بغداد، والطرفان شاملان** ══ تعريفٌ واحد لحدود الفترة في قوائم المال: `YYYY-MM-DD`
 *  ⟵ منتصفُ ليل بغداد (= ٢١:٠٠ UTC من اليوم السابق)، والنهايةُ حصريّةً عند منتصف ليل اليوم التالي. وقيمةٌ بغير هذه الصيغة
 *  تُقرأ كما كانت (`new Date`)، ونهايتُها حدٌّ شامل.
 */
export function baghdadDayBounds(startDate?: string, endDate?: string): { start: Date | null; endExclusive: Date | null } {
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  const midnight = (d: string, plus: number) => {
    const [y, m, dd] = d.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, dd + plus) - 3 * 60 * 60 * 1000);
  };
  const start = !startDate ? null : DAY.test(startDate) ? midnight(startDate, 0) : new Date(startDate);
  const endExclusive = !endDate ? null
    : DAY.test(endDate) ? midnight(endDate, 1) : new Date(new Date(endDate).getTime() + 1);
  return { start, endExclusive };
}

/** رصيدُ مريضٍ في فرع (البند ١٢، §4.bc) — انظر `getPatientBranchBalances`. */
export interface PatientBranchBalance {
  patientId: number;
  cost: number;
  paid: number;
  lastPaymentDate: Date | string | null;
  /** قيمةُ جلسات علاجٍ طبيعي لم يحضرها ولم يدفعها — **ليست ديناً** (§4.kg)؛ والدينُ `owedOf`. */
  unattended: number;
}

export interface IStorage {
  // Branches
  getBranches(): Promise<Branch[]>;
  createBranch(branch: InsertBranch): Promise<Branch>;
  getBranch(id: number): Promise<Branch | undefined>;

  // Patients
  getPatients(branchId?: number): Promise<Patient[]>;
  getPatientsByIds(ids: number[]): Promise<Patient[]>;
  getPatient(id: number): Promise<Patient | undefined>;
  createPatient(patient: InsertPatient): Promise<Patient>;
  updatePatient(id: number, patient: Partial<InsertPatient>): Promise<Patient | undefined>;
  deletePatient(id: number): Promise<void>;
  addPatientCaseType(params: {
    patientId: number;
    caseType: "amputee" | "medical_support" | "physiotherapy";
    fields: Partial<InsertPatient>;
    expertUserId?: number | null;
    expectedDeliveryDate?: string | null;
    performedBy: number | null;
    skipWorkOrder?: boolean;
    actingBranchId?: number | null;
    performedByName?: string | null;
  }): Promise<{ patient: Patient; workOrderId: number | null; caseBranchId: number | null; caseBranchMoved: boolean }>;
  mergePatients(sourceId: number, targetId: number): Promise<{ patient: Patient; moved: Record<string, number> }>;
  getPatientsSince(branchId: number, cutoff: Date | null): Promise<Patient[]>;
  getPaymentsByBranchSince(branchId: number, cutoff: Date | null): Promise<Payment[]>;
  getVisitsByBranchSince(branchId: number, cutoff: Date | null): Promise<Visit[]>;
  getBranchFinanceTotals(branchId: number): Promise<{ totalCost: number; totalPatients: number; totalPaid: number; totalPayments: number }>;

  // Visits
  getVisitsByPatientId(patientId: number): Promise<Visit[]>;
  getVisitsByPatientIds(patientIds: number[]): Promise<Visit[]>;
  getVisitsByBranch(branchId: number): Promise<Visit[]>;
  createVisit(visit: InsertVisit): Promise<Visit>;
  deleteVisit(id: number): Promise<void>;

  // Payments
  getPaymentsByPatientId(patientId: number): Promise<Payment[]>;
  getPaymentsByPatientIds(patientIds: number[]): Promise<Payment[]>;
  getPaymentsByBranch(branchId: number, date?: Date): Promise<Payment[]>;
  createPayment(payment: InsertPayment): Promise<Payment>;
  deletePayment(id: number): Promise<void>;
  updatePaymentSessionInfo(id: number, sessionCount: number | null): Promise<any>;
  updatePayment(id: number, data: { amount?: number, notes?: string | null, sessionCount?: number | null, paymentTreatmentType?: string | null, date?: Date | null }): Promise<any>;

  // Documents
  getDocumentsByPatientId(patientId: number): Promise<Document[]>;
  createDocument(document: InsertDocument): Promise<Document>;
  deleteDocument(id: number): Promise<void>;

  // Custom Stats
  getCustomStats(branchId?: number, includeGlobal?: boolean): Promise<CustomStat[]>;
  getCustomStat(id: number): Promise<CustomStat | undefined>;
  createCustomStat(stat: InsertCustomStat): Promise<CustomStat>;
  updateCustomStat(id: number, stat: Partial<InsertCustomStat>): Promise<CustomStat | undefined>;
  deleteCustomStat(id: number): Promise<void>;

  // Expenses
  getExpenses(branchId?: number, startDate?: string, endDate?: string): Promise<Expense[]>;
  getExpense(id: number): Promise<Expense | undefined>;
  createExpense(expense: InsertExpense): Promise<Expense>;
  updateExpense(id: number, expense: Partial<InsertExpense>): Promise<Expense | undefined>;
  deleteExpense(id: number): Promise<void>;
  getExpensesByCategory(branchId?: number, startDate?: string, endDate?: string): Promise<{category: string, total: number}[]>;
  getExpenseSubcategories(category: string, branchId?: number): Promise<string[]>;

  // Installment Plans
  getInstallmentPlans(branchId?: number): Promise<InstallmentPlan[]>;
  getInstallmentPlansByPatient(patientId: number): Promise<InstallmentPlan[]>;
  getInstallmentPlan(id: number): Promise<InstallmentPlan | undefined>;
  createInstallmentPlan(plan: InsertInstallmentPlan): Promise<InstallmentPlan>;
  updateInstallmentPlan(id: number, plan: Partial<InsertInstallmentPlan>): Promise<InstallmentPlan | undefined>;
  deleteInstallmentPlan(id: number): Promise<void>;

  // Accounting
  getPatientBranchBalances(branchId?: number, unattended?: Map<number, PatientUnattended>): Promise<PatientBranchBalance[]>;
  getDebtsTotal(branchId?: number): Promise<number>;
  getAccountingSummary(branchId?: number, startDate?: string, endDate?: string): Promise<{
    totalRevenue: number;
    totalPaid: number;
    totalRemaining: number;
    /** أرصدةُ المرضى الدائنة (دفعوا أكثر من كلفتهم) — تحتاج تسوية (البند ١٦، §4.bf). */
    totalCredits: number;
    /** جلساتُ علاجٍ طبيعي محدَّدة لم تُحضر ولم تُدفع — خارج `totalRemaining` (§4.kg). */
    totalUnattended: number;
    totalExpenses: number;
    netProfit: number;
    collectionRate: number;
    effectiveStartDate: string | null;
    effectiveEndDate: string;
    daysInRange: number;
  }>;
  getDailyCashSummary(date: string, branchId?: number): Promise<{
    date: string;
    branchId: number | null;
    todayRevenue: number;
    todayExpenses: number;
    todayNet: number;
    yesterdayClosing: number;
    todayClosing: number;
    revenueByService: { type: string; amount: number }[];
    expensesByCategory: { category: string; amount: number }[];
    otherSubcategoryBreakdown: { subcategory: string; amount: number }[];
  }>;
  getAllPayments(branchId?: number, startDate?: string, endDate?: string): Promise<Payment[]>;
  getAllVisits(branchId?: number, startDate?: string, endDate?: string): Promise<Visit[]>;

  // Invoices
  getInvoices(branchId?: number, status?: string, patientId?: number, startDate?: string, endDate?: string): Promise<Invoice[]>;
  getInvoiceById(id: number): Promise<Invoice | undefined>;
  createInvoice(invoice: InsertInvoice): Promise<Invoice>;
  updateInvoice(id: number, invoice: Partial<InsertInvoice>): Promise<Invoice | undefined>;
  deleteInvoice(id: number): Promise<void>;
  getNextInvoiceNumber(): Promise<string>;

  // Vendors / Suppliers
  getVendors(activeOnly?: boolean): Promise<Vendor[]>;
  getVendorById(id: number): Promise<Vendor | undefined>;
  createVendor(vendor: InsertVendor): Promise<Vendor>;
  updateVendor(id: number, vendor: Partial<InsertVendor>): Promise<Vendor | undefined>;
  deactivateVendor(id: number): Promise<void>;

  // Purchases
  getPurchases(branchId?: number, vendorId?: number, status?: string, startDate?: string, endDate?: string): Promise<Purchase[]>;
  getPurchaseById(id: number): Promise<Purchase | undefined>;
  createPurchase(purchase: InsertPurchase & { purchaseNumber?: string; createdBy?: string | null }): Promise<Purchase>;
  updatePurchase(id: number, purchase: Partial<InsertPurchase>): Promise<Purchase | undefined>;
  deletePurchase(id: number): Promise<void>;
  getNextPurchaseNumber(): Promise<string>;
  getPurchasesSummary(branchId?: number, startDate?: string, endDate?: string): Promise<{
    totalPurchases: number;
    totalPaid: number;
    totalOutstanding: number;
    purchaseCount: number;
  }>;
  
  // Invoice Items
  getInvoiceItems(invoiceId: number): Promise<InvoiceItem[]>;
  getInvoiceItemsForInvoices(invoiceIds: number[]): Promise<InvoiceItem[]>;
  createInvoiceItem(item: InsertInvoiceItem): Promise<InvoiceItem>;
  deleteInvoiceItems(invoiceId: number): Promise<void>;
  
  // Invoice Stats
  getInvoiceStats(branchId?: number, startDate?: string, endDate?: string): Promise<{
    totalInvoices: number;
    totalAmount: number;
    paidAmount: number;
    pendingAmount: number;
  }>;

  // System Settings
  getSystemSetting(key: string): Promise<string | undefined>;
  setSystemSetting(key: string, value: string): Promise<SystemSetting>;
  getAllSystemSettings(): Promise<SystemSetting[]>;

  // Branch Passwords
  getBranchPassword(branchId: number): Promise<string | undefined>;
  setBranchPassword(branchId: number, password: string): Promise<BranchPassword>;
  getAllBranchPasswords(): Promise<BranchPassword[]>;

  // Branch Management
  deleteBranch(id: number): Promise<{ success: boolean; error?: string }>;
  getBranchPatientCount(branchId: number): Promise<number>;

  // Branch Settings
  getBranchSettings(branchId: number): Promise<BranchSetting | undefined>;
  getAllBranchSettings(): Promise<BranchSetting[]>;
  setBranchSettings(branchId: number, settings: Partial<InsertBranchSetting>): Promise<BranchSetting>;

  // Employee accuracy
  getEmployeeAccuracy(params: {
    branchId?: number;
    startDate: string;
    endDate: string;
  }): Promise<EmployeeAccuracyRow[]>;
  getPerformanceTargets(): Promise<PerformanceTargets>;
  setPerformanceTargets(targets: PerformanceTargets): Promise<PerformanceTargets>;

  // System Users
  getSystemUsers(): Promise<SystemUser[]>;
  getSystemUser(id: number): Promise<SystemUser | undefined>;
  getSystemUserByUsername(username: string): Promise<SystemUser | undefined>;
  createSystemUser(user: InsertSystemUser): Promise<SystemUser>;
  updateSystemUser(id: number, user: Partial<InsertSystemUser>): Promise<SystemUser | undefined>;
  deleteSystemUser(id: number): Promise<void>;

  // Treatment Plans
  getTreatmentPlans(patientId: number): Promise<TreatmentPlan[]>;
  createTreatmentPlan(plan: InsertTreatmentPlan): Promise<TreatmentPlan>;
  updateTreatmentPlan(id: number, plan: Partial<InsertTreatmentPlan>): Promise<TreatmentPlan>;
  deleteTreatmentPlan(id: number): Promise<void>;

  // Surveys
  getSurveyTemplates(): Promise<SurveyTemplate[]>;
  getSurveyTemplate(id: number): Promise<SurveyTemplate | undefined>;
  createSurveyTemplate(template: InsertSurveyTemplate): Promise<SurveyTemplate>;
  getSurveyQuestions(templateId: number): Promise<SurveyQuestion[]>;
  createSurveyQuestion(question: InsertSurveyQuestion): Promise<SurveyQuestion>;
  getSurveyResponses(branchId?: number): Promise<SurveyResponse[]>;
  getSurveyResponsesByPatient(patientId: number): Promise<SurveyResponse[]>;
  createSurveyResponse(response: InsertSurveyResponse): Promise<SurveyResponse>;
  getSurveyResponse(id: number): Promise<SurveyResponse | undefined>;
  getSurveyAnswers(responseId: number): Promise<SurveyAnswer[]>;
  createSurveyAnswer(answer: InsertSurveyAnswer): Promise<SurveyAnswer>;
}

/**
 * **العمليةُ التشغيلية لبيع جهاز — مقروءةً بهويّتها كاملة.**
 *
 * تُنتجها `startDeviceSaleOperationallyTx` عند فتح العملية، وتقرؤها
 * `loadDeviceSaleOperationTx` عند اعتماد مبلغها لاحقاً. والنصفُ الماليُّ
 * يأخذها كما هي في الحالتين — **فحسابٌ واحد لا حسابان**.
 *
 * وتحمل معها **لقطةَ ما قبل البيع** (`priorCaseCost` وأخواتها) لأنها
 * تُقرأ تحت القفل قبل أن يلمسها شيء. ولو أعاد النصفُ الماليُّ قراءتها
 * بنفسه لقرأ ما كتبه النصفُ التشغيليُّ قبله فحسب فرقاً كاذباً.
 */
export interface DeviceSaleOperation {
  patientId: number;
  serviceType: "prosthetic" | "medical_support";
  branchId: number | null;
  workOrderId: number;
  /** **الخبيرُ الحاليُّ على الأمر** — الإسنادُ التشغيليُّ المعتمَد. */
  expertUserId: number;
  episodeId: number | null;
  /** **ما طُلب كما قُرئ تحت القفل** — لا كما وصل في الطلب. */
  requestedItem: string | null;
  caseId: number;
  /** كلفةُ الخيط **قبل** أن يلمسها هذا البيع. */
  priorCaseCost: number;
  priorCaseSource: string | null;
  /** مجموعُ المريض قبله. */
  priorTotalCost: number;
  /** **ما قُيِّد من هذه الحلقة في المحاسبة** قبله — لا «بكم اتُّفق». */
  priorEpisodeAgreedCost: number;
  /** صفُّ المريض بعد الكتابة التشغيلية (المواصفات والراية). */
  patient: Patient;
}

/** **ما يحتاجه النصفُ الماليُّ وحده** — فيُنادى من بيعٍ بأمر تصنيع (`DeviceSaleOperation`) ومن بيعٍ جاهزٍ بلا أمر (§4.cu). */
export type DeviceSaleFinancialBasis = Pick<DeviceSaleOperation,
  "patientId" | "serviceType" | "branchId" | "episodeId" | "caseId"
  | "priorCaseCost" | "priorCaseSource" | "priorTotalCost" | "priorEpisodeAgreedCost">;

/**
 * ══ **بيعُ أجزاءٍ جاهزة — بلا خبيرٍ ولا أمر تصنيع** (ترحيل ١١٧، §4.cu، قرارُ المالك ٢٠٢٦-١٠-٠٨) ══════════════════
 *
 * «لا أمرَ تصنيعٍ للسليكون أو القدم أو البقيّة — الأمرُ للقالب وللطرف الكامل وللمسند»، والغلافُ الإسفنجيّ للخبير كذلك.
 * فهذا نظيرُ `startDeviceSaleOperationallyTx` للجاهز: قفلُ الخيط ثمّ الحلقة بعينها · مسارُها كما يتوقّعه البابُ · حالتُها
 * التي يُباع منها (`awaiting_exam` على «بلا معاينة»، و`examined` بعد المعاينة) · **أجزاءٌ لا يصنعها خبير** (`needsExpertOrder`
 * تحت القفل لا من الطلب) · فرعُ العملية فرعُ الحلقة — ثمّ **تُسلَّم الحلقةُ يومَها** (`markEpisodeSoldReadyTx`). وتُرجع لقطةَ
 * ما قبل البيع ليقيّد `applyDeviceSaleFinancialsTx` القائمُ المبلغَ بحرفه — **لا محاسبةَ ثانية**.
 */
export async function startReadyPartSaleTx(tx: any, params: {
  patientId: number;
  deviceEpisodeId: number;
  expectServicePath: "exam" | "no_exam";
  actingBranchId?: number | null;
}): Promise<DeviceSaleFinancialBasis & { requestedItem: string; extraComponents: string[] }> {
  const [existing] = await tx.select().from(patients).where(eq(patients.id, params.patientId));
  if (!existing) throw new Error("المريض غير موجود");
  if (existing.deletedAt) throw new Error(PATIENT_IN_TRASH_ERROR);
  //  بيعٌ ⟵ «نزّل التطبيق للمريض» عند الردّ الناجح إن كان مؤهَّلاً بلا جهاز (بوابةُ المريض).
  notePortalInvite(existing.id);

  const locked = await lockCaseAndReadExactEpisode(tx, {
    patientId: params.patientId, serviceType: "prosthetic", episodeId: params.deviceEpisodeId,
  });
  const ep = locked.episode;
  if (!ep || locked.caseId === null) {
    throw new DeviceEpisodeError("تغيّرت حالة طلب الجهاز — أعد فتح الصفحة", 409);
  }
  //  **وحلقةٌ بلا مسار** (قبل ٠٦٥) مسارُها المعاينة — فُحصت عند طبيبٍ كما يُفحص كلُّ طلبٍ قديم.
  const epPath = ep.servicePath ?? "exam";
  if (epPath !== params.expectServicePath) {
    throw new DeviceEpisodeError(params.expectServicePath === "no_exam"
      ? "هذا الطلب على مسار المعاينة — يمرّ بالطبيب ثم «إتمام البيع»"
      : "هذا الطلب على مسار «بلا معاينة» — يُسجَّل من «شراء جزء»", 409);
  }
  if (ep.adminVoidReversalId !== null && ep.adminVoidReversalId !== undefined) {
    throw new DeviceEpisodeError("هذا الطلب ملغى إدارياً", 409);
  }
  const fromStatus = epPath === "no_exam" ? "awaiting_exam" as const : "examined" as const;
  if (ep.status !== fromStatus) {
    throw new DeviceEpisodeError(fromStatus === "examined" && ep.status === "awaiting_exam"
      ? "لا يمكن البيع قبل معاينة الطبيب لهذا الطلب بالذات"
      : "تغيّرت حالة هذا الطلب — حدّث الصفحة", 409);
  }
  //  **والقاعدةُ تُقرأ تحت القفل**: قالبٌ أو غلافٌ إسفنجيّ أو جهازٌ كامل ⟵ أمرُ تصنيعٍ عند الخبير، لا بيعٌ جاهز.
  if (needsExpertOrder("prosthetic", ep.requestedItem, ep.extraComponents)) {
    throw new DeviceEpisodeError(
      "في هذا الطلب قالبٌ أو غلافٌ إسفنجيّ أو جهازٌ كامل — يُصنع عند الخبير بأمر تصنيع، فاختر الخبير", 409);
  }
  //  **فرعُ العملية فرعُ الحلقة** — كما يحرسه البيعُ بأمر (`startDeviceSaleOperationallyTx`): لا مالَ في فرعٍ وحلقتُه في آخر.
  const opBranchId = params.actingBranchId ?? existing.branchId ?? null;
  if (locked.branchId !== null && opBranchId !== null && Number(locked.branchId) !== Number(opBranchId)) {
    throw new DeviceEpisodeError(
      "طلب الجهاز مفتوحٌ على فرعٍ آخر غير فرع العملية — صحّح العملية إدارياً قبل البيع.", 409);
  }

  const [kase] = await tx.select().from(patientCases).where(eq(patientCases.id, locked.caseId));
  const basis: DeviceSaleFinancialBasis = {
    patientId: params.patientId, serviceType: "prosthetic",
    branchId: locked.branchId ?? opBranchId, episodeId: ep.id, caseId: locked.caseId,
    priorCaseCost: kase?.cost || 0, priorCaseSource: kase?.costSource ?? null,
    priorTotalCost: existing.totalCost || 0, priorEpisodeAgreedCost: ep.agreedCost,
  };

  await tx.update(patients).set({ isAmputee: true }).where(eq(patients.id, params.patientId));
  const sold = await markEpisodeSoldReadyTx(tx, { episodeId: ep.id, fromStatus });
  if (!sold) throw new DeviceEpisodeError("تغيّرت حالة هذا الطلب — حدّث الصفحة", 409);
  return { ...basis, requestedItem: String(ep.requestedItem), extraComponents: ep.extraComponents ?? [] };
}

/**
 * ══ ① النصفُ التشغيليّ — **يبدأ العمل ولا يمسّ ديناراً** ══════════════
 *
 * حارسُ الأمر النشط · قفلُ الخيط · هويّةُ الحلقة وحالتُها · مواصفاتُ
 * الجهاز على الملفّ وتفاصيلُ الحالة · انتقالُ الحلقة إلى التصنيع · أمرُ
 * التصنيع وسجلُّه وحدثُه.
 *
 * **ولا `total_cost` ولا `cost_entries` ولا كلفةَ حالة ولا `agreed_cost`.**
 * فمريضٌ اشترى قالباً بلا معاينة يبدأ تصنيعُه الآن، ويبقى مبلغُه خارج
 * الدفاتر حتى يعتمده طبيب — وحتى **العمليةُ بلا أجر** تكتمل من هنا وحدها.
 */
export async function startDeviceSaleOperationallyTx(tx: any, params: {
  patientId: number;
  serviceType: "prosthetic" | "medical_support";
  fields: Partial<InsertPatient>;
  expertUserId: number;
  assignedBy: number | null;
  deviceEpisodeId?: number | null;
  /** منشأُ الجهاز — للصيانة. البناءُ الأوليّ لا منشأَ له: نحن نصنعه. */
  deviceOrigin?: string | null;
  /**
   * **«بلا أجر» واقعةٌ تُحفَظ** (ترحيل ٠٦٧) — لا غيابُ صفّ.
   *
   * `undefined` = ليس من مسار «بلا معاينة» أصلاً، فيبقى العمودُ `NULL`
   * صادقاً. و`true`/`false` جوابٌ صريحٌ سجّله الموظّف.
   */
  noExamNoCharge?: boolean;
  /**
   * **مسارُ العملية المتوقَّع** — يُطابَق بما في الصفّ المقفول.
   *
   * فبابُ «بلا معاينة» لا يبيع طلباً على مسار المعاينة ولو حمل معرّفَه،
   * **ويُقال ذلك برسالته الصحيحة** لا برسالةِ «لم يفحصها طبيب».
   */
  expectServicePath?: "exam" | "no_exam";
  /**
   * **الفرعُ الذي تقع فيه هذه العملية** (ترحيل ٠٨٠) — يحسمه المُستدعي
   * بـ`resolveActingBranchId` بعد أن يتحقّق أنه يصل هذا الملفَّ. غيابُه
   * يُبقي السلوكَ القائم: فرعُ تسجيل المريض.
   */
  actingBranchId?: number | null;
}): Promise<DeviceSaleOperation> {
  const { patientId, serviceType, fields, expertUserId, assignedBy } = params;
  const wantEpisode = params.deviceEpisodeId ?? null;

  const [existing] = await tx.select().from(patients).where(eq(patients.id, patientId));
  if (!existing) throw new Error("المريض غير موجود");
  //  **ولا عملَ على ملفٍّ في السلّة** (ترحيل ٠٦٨) — بابُه الاستعادة.
  if (existing.deletedAt) throw new Error(PATIENT_IN_TRASH_ERROR);
  //  بيعٌ ⟵ «نزّل التطبيق للمريض» عند الردّ الناجح إن كان مؤهَّلاً بلا جهاز (بوابةُ المريض).
  notePortalInvite(existing.id);

  // ══ الوضع يُحسم **داخل** المعاملة، خلف قفل الخيط ═══════════════════
  // قراءة النقطة ترشيحٌ لا قرار: بينها وبين هنا قد تُفتح حلقة. ولو
  // مضينا على قراءةٍ بائتة تقول «لا حلقة» لأنشأنا أمر بناءٍ يتيماً
  // بينما حلقةٌ مفتوحة تنتظره — نصفُ حالةٍ لا يُصلحها شيء بعد وقوعها.
  // فالقفل على صفّ الخيط — نقطة القفل نفسها التي يستعملها
  // `startDeviceEpisode` — هو ما يجعل الطريقين متسلسلين حقاً.
  //
  // ══ **والحلقةُ بمعرّفها لا بـ«المفتوحة»** (ترحيل ٠٧٣) ═══════════════════
  // طلبٌ يحمل `deviceEpisodeId` صريحاً يعني حلقةً **بعينها** — لا أيَّ
  // حلقةٍ مفتوحة صادف الخيطُ حملها. فحلقاتٌ مفتوحةٌ متعدّدة صارت ممكنة،
  // و«الحلقةُ المفتوحة» عبر `LIMIT 1` بلا `ORDER BY` تختار عشوائياً حين
  // تتعدّد — فطلبٌ لحلقةٍ محدَّدة كان سيُرَدّ خطأً لمجرّد أن حلقةً أخرى
  // فازت بالاختيار العشوائيّ، رغم أن المطلوبة موجودةٌ وصحيحة. نفسُ نمط
  // `loadDeviceSaleOperationTx` المجاورة بحرفه.
  const locked = wantEpisode !== null
    ? await lockCaseAndReadExactEpisode(tx, { patientId, serviceType, episodeId: wantEpisode })
    : { ...await lockCaseAndReadOpenEpisode(tx, { patientId, serviceType }),
        branchId: null as number | null };
  const { episode } = locked;
  if (wantEpisode !== null) {
    if (!episode) {
      throw new DeviceEpisodeError("تغيّرت حالة طلب الجهاز — أعد فتح الصفحة", 409);
    }
    //  **ومسارُ الطلب يُقرأ من صفّه** — فبابُ «بلا معاينة» لا يبيع طلباً
    //  على مسار المعاينة، ويُقال ذلك برسالته الصحيحة.
    if (params.expectServicePath !== undefined
      && episode.servicePath !== params.expectServicePath) {
      throw new DeviceEpisodeError(
        params.expectServicePath === "no_exam"
          ? "هذا الطلب على مسار المعاينة — يمرّ بالطبيب ثم «تفاصيل البيع»"
          : "هذا الطلب على مسار «بلا معاينة» — يُسجَّل من «بيع بلا معاينة»", 409);
    }
    // ══ **والحارسُ يقرأ المسار لا الحالةَ وحدها** (المرحلة الثالثة) ══
    //  `awaiting_exam` على مسار المعاينة تعني «لم يفحصها طبيبٌ بعد»
    //  فتُردّ. وعلى مسار «بلا معاينة» (٠٦٥) تعني «لا فحصَ مطلوبٌ أصلاً»
    //  — والمالُ هناك يمرّ بمراجعةٍ ماليةٍ مستقلّة (٠٦٧) لا بالمعاينة.
    //  والمسارُ يُقرأ من الصفّ **تحت القفل** لا من الطلب.
    const noExamSellable = episode.servicePath === "no_exam"
      && episode.status === "awaiting_exam";
    if (episode.status !== "examined" && !noExamSellable) {
      throw new DeviceEpisodeError(
        "لا يمكن تخصيص الجهاز قبل معاينة الطبيب لهذا الطلب بالذات", 409,
      );
    }
    // ══ **والجهازُ الكاملُ لا يُباع بلا معاينة** (المرحلة الثالثة) ══════
    //  الجزءُ بديلٌ لقطعةٍ وُصفت يوماً، والجهازُ الكاملُ قرارٌ سريريٌّ من
    //  أوّله: مقاسٌ ونوعُ بترٍ ومفصلٌ وقدم. فطلبُه على مسار «بلا معاينة»
    //  **يُردّ ولا يُصحَّح بصمت** — وتصحيحُ مساره بابُه التصحيحُ الإداريّ.
    //
    //  **وطرفاً كان أو مسنداً** (قرارُ المالك بعد ٢٤٩): والحلقةُ الموروثة
    //  التي فُتحت قبل هذا الحارس تُردّ هنا عند البيع — فلا يُغيَّر مسارُها
    //  بصمت، وبابُها المعاينةُ أو التصحيحُ الإداريّ كما تقول الرسالة.
    const saleRefusal = noExamSellable
      ? noExamSaleRefusal(serviceType, episode.requestedItem) : null;
    if (saleRefusal) throw new DeviceEpisodeError(saleRefusal, 409);
  } else if (episode) {
    // حلقةٌ وُلدت بعد قراءة النقطة: المسار القديم لم يعد صالحاً.
    throw new DeviceEpisodeError(
      "تغيّرت حالة طلب الجهاز — حدّث الصفحة وأكمل الطلب الجديد", 409,
    );
  }

  // ══ بناءٌ أوليٌّ يزاحم بناءً أولياً آخر **لنفس الحلقة بعينها** — لا لنفس
  // (المريض، الخدمة) وحدها (ترحيل ٠٧٣، قرارُ المالك: أيّ عددٍ من عمليات
  // الأجهزة المستقلّة لمريضٍ واحد في آنٍ واحد). طلبٌ **محدَّدُ الهوية**
  // (`episode` غيرُ فارغة هنا، أي هويّتُه تحقّقت للتوّ فوق) لا يزاحمه إلّا
  // أمرٌ آخر على الحلقة نفسها؛ وطلبٌ **بلا هوية** يبقى محروساً بالقاعدة
  // القديمة — (مريض، خدمة) بلا حلقة.
  //
  // ══ **وبعد تحقّق الهويّة لا قبله** (تصحيحٌ) ═══════════════════════════
  // كان هذا الفحصُ يقع **قبل** حلّ الحلقة، على `wantEpisode` الخام — معرّفٌ
  // لم يُتحقَّق بعد من أنه يخصّ هذا المريضَ وهذه الخدمة. فحلقةٌ تخصّ مريضاً
  // آخر يصادف أن لها أمرَ بناءٍ نشطاً كانت تُبلَّغ «أمرٌ منافسٌ قائم»
  // (`ActiveAssignmentError`، بلا `.status`) بدل «هذا الجهاز ليس لك»
  // (`DeviceEpisodeError`، ٤٠٩) — تسرّبُ معلومةٍ عن مريضٍ آخر، ورسالةٌ
  // خاطئةٌ معاً. الآن `episode.id` **مُتحقَّقٌ من هويّته** (ينتمي لهذا
  // المريض ولهذه الخدمة) قبل أن يُقاس أيُّ تنافسٍ عليه.
  const openWo = await tx.select({ id: prostheticWorkOrders.id }).from(prostheticWorkOrders)
    .where(and(
      sql`COALESCE(${prostheticWorkOrders.purpose}, 'initial_build') = 'initial_build'`,
      sql`${prostheticWorkOrders.status} NOT IN ('completed','cancelled')`,
      episode !== null
        ? eq(prostheticWorkOrders.deviceEpisodeId, episode.id)
        : and(
          eq(prostheticWorkOrders.patientId, patientId),
          eq(prostheticWorkOrders.serviceType, serviceType),
          isNull(prostheticWorkOrders.deviceEpisodeId),
        ),
    )).limit(1);
  if (openWo.length > 0) throw new ActiveAssignmentError();

  //  ══ **الفرعُ الذي تقع فيه هذه العملية** (ترحيل ٠٨٠) ═══════════════════
  //  كان دائماً فرعَ تسجيل المريض. ومذ صار الملفُّ يُتاح لفروعٍ إضافية،
  //  صارت العمليةُ تُنسَب **للفرع الذي حدثت فيه** — يمرّره المُستدعي بعد أن
  //  يتحقّق أنه يصل هذا الملفَّ فعلاً (`resolveActingBranchId`). وغيابُه
  //  يُبقي السلوكَ القائم بحرفه: فرعُ التسجيل.
  //
  //  **ولا يُعاد كتابةُ صفٍّ قائم**: خيطُ حالةٍ موجودٌ يبقى بفرعه، وإنما
  //  الجديدُ وحده (الحالةُ إن لم تكن، وأمرُ العمل) يأخذ فرعَ العملية.
  const opBranchId = params.actingBranchId ?? existing.branchId;

  // ══ **ولا أمرَ في فرعٍ مرتبطٍ بحلقةٍ من فرعٍ آخر** ═════════════════════
  //  الأمرُ والحلقةُ عمليةٌ واحدة: افتراقُ فرعيهما يجعل مالَها يُنسَب بعد شهرٍ
  //  إلى فرعٍ لم يعمل فيها. والتصحيحُ بابُه نقلُ العملية إدارياً لا الصمت.
  //
  //  **والمقارنةُ بفرع العملية لا بفرع تسجيل المريض** (ترحيل ٠٨٠): مذ صار
  //  الملفُّ يُتاح لفروعٍ إضافية، صار الفرعُ الصحيحُ لهذه العملية هو الفرعُ
  //  الذي تقع فيه — وقد يكون غيرَ فرع التسجيل بحقٍّ تامّ. والثابتُ المحفوظ
  //  هو **اتّحادُ فرعِ الأمر وفرعِ حلقته**، وهو ما يُقاس هنا.
  if (episode) {
    const eb = await tx.execute(sql`
      SELECT branch_id FROM patient_device_episodes WHERE id = ${episode.id}
    `);
    const epBranch = (eb.rows ?? [])[0]?.branch_id ?? null;
    if (epBranch !== null && opBranchId !== null
      && Number(epBranch) !== Number(opBranchId)) {
      throw new DeviceEpisodeError(
        "طلب الجهاز مفتوحٌ على فرعٍ آخر غير فرع المريض الحالي —"
        + " صحّح العملية إدارياً قبل بدئها، فلا يُفتَح أمرٌ في فرعٍ وحلقتُه في آخر.",
        409,
      );
    }
  }

  const [existingCase] = await tx.select().from(patientCases)
    .where(and(eq(patientCases.patientId, patientId), eq(patientCases.caseType, serviceType)));

  //  **لقطةُ ما قبل البيع** — تُؤخذ الآن تحت القفل، ويقرؤها النصفُ الماليّ
  //  ولو جرى بعد شهرٍ في معاملةٍ أخرى.
  const priorCaseCost = existingCase?.cost || 0;
  const priorCaseSource = existingCase?.costSource ?? null;
  const priorTotalCost = existing.totalCost || 0;
  const priorEpisodeAgreedCost = episode ? episode.agreedCost : 0;

  // مواصفاتُ الجهاز والرايةُ — كتابةٌ **تشغيلية** لا مالية.
  const patch: any = { ...fields };
  if (serviceType === "prosthetic") patch.isAmputee = true; else patch.isMedicalSupport = true;
  const [patient] = await tx.update(patients).set(patch).where(eq(patients.id, patientId)).returning();

  // ══ **مواصفاتُ الحالة من معاينة هذا الجهاز** (المرحلة الثانية من قطار
  // الإصلاح — تدقيق ٢٠٢٦-٠٩-١٢، MULTI-2) ═══════════════════════════════════
  //  أعمدةُ صفّ المريض كتبتها **آخرُ** معاينةٍ وُقّعت — لأيّ جهازٍ من أجهزته.
  //  فمريضٌ بجهازين (٠٧٣): بيعُ A بعد توقيع معاينة B كان يلتقط مواصفاتِ B
  //  في تفاصيل الحالة. فحلقةٌ لها معاينةٌ فعّالة تُلتقَط مواصفاتُها من وصفتها
  //  **هي** (موقعُ البتر بالمركِّب البايتيّ نفسِه)، وما لم تقله الوصفةُ يُكمَل
  //  ممّا أدخله هذا البيعُ صراحةً (`fields`، للإدارة وحدها) — **لا من عمودٍ
  //  قد يخصّ جهازاً آخر**. ووقائعُ المريض (سببُ الإصابة وتاريخُها ونوعُها)
  //  تبقى من صفّه. وبلا حلقةٍ أو بلا معاينةٍ فعّالة — **أو بوصفةٍ لا تقول عن
  //  الجهاز شيئاً** (`hasAnySpec`) — الأعمدةُ كما كانت دائماً: لقطةٌ فارغة
  //  ليست حقيقةً عن الجهاز، وإخراجُها كان يمحو ما كان يُقرأ.
  const episodeExam = episode
    ? await effectiveExamForEpisode(episode.id, tx, serviceType as "prosthetic" | "medical_support")
    : null;
  const examSpecs = episodeExam
    ? deviceSpecsFromPrescription(serviceType, episodeExam.prescription) : null;
  const rxSpecs = examSpecs && hasAnySpec(examSpecs) ? examSpecs : null;
  const explicitSpecs: Record<string, string> = {};
  for (const [k, v] of Object.entries(fields ?? {})) {
    if (typeof v === "string" && v.trim()) explicitSpecs[k] = v.trim();
  }
  // ══ **وما سكتت عنه الوصفةُ يُكمَل من الملفّ — حين لا لبسَ وحده** ══════════
  //  موقعُ البتر وجهةُ الإصابة **ليسا من مفاتيح الوصفة**، وبانيَ البتر
  //  اختياريٌّ في نافذة التوقيع: فطبيبٌ يكتب نوعَ الطرف ولا يلمس البانيَ كان
  //  يُخرج لقطةَ بيعٍ بلا موقعِ بترٍ إطلاقاً — وهو أحملُ حقيقةٍ في بناء طرف.
  //  فإن كان للخيط **حلقةٌ واحدة** فعمودُ الملفّ لا يمكن أن يصف جهازاً غيرَها
  //  (كتبه التسجيلُ أو هذه المعاينةُ نفسُها) ⟶ يُكمَل منه. وبأكثرَ من حلقةٍ
  //  يبقى فارغاً: **الصمتُ أصدقُ من استعارةِ مواصفةِ جهازٍ آخر** — وذاك هو
  //  العطبُ الذي أُغلق. والوصفةُ تعلو على الاثنين دائماً.
  let fileFill: Record<string, any> = {};
  if (rxSpecs && episode) {
    const ec = await tx.execute(sql`
      SELECT count(*)::int AS n FROM patient_device_episodes WHERE case_id = ${episode.caseId}
    `);
    if (Number((ec.rows ?? [])[0]?.n ?? 0) <= 1) {
      fileFill = serviceType === "prosthetic" ? {
        amputationSite: patient.amputationSite, prostheticType: patient.prostheticType,
        siliconType: patient.siliconType, siliconSize: patient.siliconSize,
        suspensionSystem: patient.suspensionSystem, footType: patient.footType,
        footSize: patient.footSize, kneeJointType: patient.kneeJointType,
        injurySide: patient.injurySide,
      } : { supportType: patient.supportType, injurySide: patient.injurySide };
    }
  }
  // Build the case details from the freshly-updated patient fields.
  const detailsForType: Record<string, any> = rxSpecs
    ? (serviceType === "prosthetic" ? {
        injuryCause: patient.injuryCause, injuryDate: patient.injuryDate, injuryType: patient.injuryType,
        ...fileFill, ...explicitSpecs, ...rxSpecs,
      } : {
        injuryCause: patient.injuryCause, injuryDate: patient.injuryDate,
        ...fileFill, ...explicitSpecs, ...rxSpecs,
      })
    : serviceType === "prosthetic" ? {
    amputationSite: patient.amputationSite, prostheticType: patient.prostheticType,
    siliconType: patient.siliconType, siliconSize: patient.siliconSize,
    suspensionSystem: patient.suspensionSystem, footType: patient.footType,
    footSize: patient.footSize, kneeJointType: patient.kneeJointType, injurySide: patient.injurySide,
    injuryCause: patient.injuryCause, injuryDate: patient.injuryDate, injuryType: patient.injuryType,
  } : {
    supportType: patient.supportType, injurySide: patient.injurySide,
    injuryCause: patient.injuryCause, injuryDate: patient.injuryDate,
  };
  //  **ونوعُ الطرف مبنيّاً** (§4.dw التكملة ٢) — الاسمُ نفسُه الذي تقوله الاستمارة، لا عمودٌ قد يخصّ جهازاً آخر.
  if (rxSpecs && serviceType === "prosthetic") {
    const name = prostheticTypeText({ ...detailsForType, prostheticType: rxSpecs.prostheticType ?? "" });
    if (name) detailsForType.prostheticType = name;
  }
  const cleanDetails = Object.fromEntries(Object.entries(detailsForType).filter(([, v]) => v !== null && v !== undefined && v !== ""));



  //  حالةٌ جديدة تُفتَح **بكلفةٍ صفر**: الكلفةُ يكتبها النصفُ الماليّ وحده، فما لم يُعتمَد مبلغُه
  //  لا يظهر رقمٌ في أيّ تقرير. **وقائمةٌ مغلقةٌ تُفتَح مُدقَّقةً** (§4.ar البند ٣٣): كان البيعُ يُكتب على
  //  القسم المغلق كما هو — طلبٌ ينتظر البيع، ثمّ أُغلق القسم، ثمّ أُتمّ — فلا يراه قارئٌ يشترط `active`.
  const ensured = (await ensureCaseTx(tx, {
    patientId, caseType: serviceType, branchId: opBranchId,
    create: { cost: 0, details: cleanDetails, costSource: "manual" },
    reopen: { reason: "إتمام بيع جهاز", actor: { userId: assignedBy } },
  }))!;
  const caseId: number = ensured.id;
  if (!ensured.created) {
    await tx.update(patientCases).set({ details: cleanDetails, updatedAt: new Date() })
      .where(eq(patientCases.id, caseId));
  }

  //  الحلقةُ تدخل التصنيع **بلا سعر**: `agreed_cost` معناه «كم قُيِّد في
  //  المحاسبة»، ويكتبه النصفُ الماليُّ حين يقع القيدُ فعلاً.
  if (episode) {
    await startEpisodeManufacturingTx(tx, { episodeId: episode.id });
  }

  const [wo] = await tx.insert(prostheticWorkOrders).values({
    patientId, branchId: opBranchId, expertUserId, serviceType,
    status: "active", currentStage: FIRST_STAGE, expectedDeliveryDate: null, assignedBy,
    // بناءٌ أولي صراحةً لا اعتماداً على قيمة العمود الافتراضية، والرابط
    // معه: أمرُ جهازٍ حيّ بلا هويّته يتيمٌ لا يُنهي حلقته أبداً.
    purpose: "initial_build",
    deviceEpisodeId: episode?.id ?? null,
    //  **ومنشأُ الجهاز واقعةٌ تشغيلية** (٠٦٧): البناءُ الأوليُّ لا منشأَ له
    //  — نحن نصنعه — فيبقى `NULL`. والصيانةُ وحدها تقوله.
    deviceOrigin: params.deviceOrigin ?? null,
    //  **و«بلا أجر» تُحفَظ في المعاملة نفسِها** التي تبدأ العمل — فالواقعةُ
    //  تنجو ولو لم يُنشَأ صفُّ مبلغٍ إطلاقاً.
    noExamNoCharge: params.noExamNoCharge ?? null,
  }).returning();
  const [created] = await tx.insert(prostheticWorkHistory).values({
    workOrderId: wo.id, actionType: "created", fromStage: null, toStage: FIRST_STAGE,
    notes: `تخصيص الطرف/المسند وإسناده للخبير ${(await tx.select({ displayName: systemUsers.displayName }).from(systemUsers).where(eq(systemUsers.id, expertUserId)))[0]?.displayName ?? "#" + expertUserId}`, performedBy: assignedBy,
  }).returning({ id: prostheticWorkHistory.id });
  // مسار إنشاء رابع — «تخصيص وإسناد خبير» من سجلّ المرضى.
  await recordOrderCreatedEvent(tx, {
    order: wo, stage: FIRST_STAGE, historyId: created.id,
  });
  //  §4.jt — خبيرٌ فوق حدّ المتأخرين ⟵ الأمرُ ينتظر اعتمادَ المالك (والبيعُ والدفعةُ محفوظان)، ولا تنبيهَ قبله.
  await holdAssignmentIfOverCapTx(tx, { orderId: wo.id, expertUserId, previousExpertUserId: null, actorUserId: assignedBy });
  //  **تنبيهُ الخبير** (§4.by) — بيعٌ على مسار المعاينة، أو بيعُ جزءٍ بلا معاينة، أو خصمٌ اعتُمد.
  await notifyOrderAssigned(tx as any, {
    orderId: wo.id, patientId, branchId: opBranchId, expertUserId, purpose: "initial_build", serviceType, actorUserId: assignedBy,
  });

  return {
    patientId, serviceType, branchId: opBranchId,
    workOrderId: wo.id, expertUserId, episodeId: episode?.id ?? null,
    requestedItem: episode?.requestedItem ?? null, caseId,
    priorCaseCost, priorCaseSource, priorTotalCost, priorEpisodeAgreedCost,
    patient,
  };
}

/**
 * **تقرأ عمليةً تشغيليةً قائمة** — بالهويّة الدقيقة وتحت القفل.
 *
 * يناديها اعتمادُ مبلغٍ معلَّق: العملُ وقع سلفاً وأمرُه قائم، فلا يُنشَأ
 * ثانٍ. وتُنتج **الشكلَ نفسَه** الذي يُنتجه النصفُ التشغيليّ، فيأخذه
 * النصفُ الماليُّ بلا أن يعرف من أين جاء.
 *
 * **والهويّةُ تُطابَق بالكامل** (المريض · الخدمة · الفرع · الحلقة · ما
 * طُلب): مبلغٌ يُقيَّد على أمرٍ غيرِ الذي وُصف يُنسب مالاً إلى جهازٍ لم
 * يُبَع. والتناقضُ **يُردّ ولا يُصحَّح بصمت**.
 */
export async function loadDeviceSaleOperationTx(tx: any, params: {
  patientId: number;
  serviceType: "prosthetic" | "medical_support";
  workOrderId: number;
  deviceEpisodeId: number | null;
  branchId: number | null;
  caseId?: number | null;
  requestedItem?: string | null;
}): Promise<DeviceSaleOperation> {
  const [existing] = await tx.select().from(patients).where(eq(patients.id, params.patientId));
  if (!existing) throw new DeviceEpisodeError("المريض غير موجود", 404);
  if (existing.deletedAt) throw new DeviceEpisodeError(PATIENT_IN_TRASH_ERROR, 409);

  // ══ **الحلقةُ بمعرّفها لا بـ«المفتوحة»** ═════════════════════════════
  //  «العمليةُ تمضي والمالُ ينتظر» يعني أن الجزءَ قد يُصنَّع **ويُسلَّم**
  //  قبل أن يفرغ الطبيبُ لمبلغه. والبحثُ عن «حلقةٍ مفتوحة» لا يجد المسلَّم،
  //  **فيصير الجهازُ المسلَّمُ بحقٍّ غيرَ قابلٍ للاعتماد أبداً**.
  //
  //  وترتيبُ القفل هو القانونيُّ نفسُه: **الخيطُ أوّلاً ثمّ الحلقة**.
  const locked = params.deviceEpisodeId !== null
    ? await lockCaseAndReadExactEpisode(tx, {
      patientId: params.patientId, serviceType: params.serviceType,
      episodeId: params.deviceEpisodeId,
    })
    : { ...await lockCaseAndReadOpenEpisode(tx, {
      patientId: params.patientId, serviceType: params.serviceType,
    }), branchId: null as number | null };
  const { caseId, episode } = locked;
  if (caseId === null) {
    throw new DeviceEpisodeError("لا توجد حالة لهذا النوع على ملفّ المريض", 409);
  }

  const wor = await tx.execute(sql`
    SELECT id, patient_id, branch_id, service_type, purpose, status,
           device_episode_id, expert_user_id, admin_void_reversal_id
      FROM prosthetic_work_orders WHERE id = ${params.workOrderId} FOR UPDATE
  `);
  const wo = (wor.rows ?? [])[0];
  if (!wo) throw new DeviceEpisodeError("أمر التصنيع غير موجود", 409);

  const IDENTITY_MISMATCH =
    "بيانات العملية لا تطابق أمر التصنيع المسجَّل — راجع الملفّ إدارياً قبل قيد المبلغ";
  const mismatch =
    Number(wo.patient_id) !== params.patientId
    || String(wo.service_type) !== params.serviceType
    || (params.branchId !== null && Number(wo.branch_id) !== params.branchId)
    || Number(wo.device_episode_id ?? 0) !== Number(params.deviceEpisodeId ?? 0);
  if (mismatch) throw new DeviceEpisodeError(IDENTITY_MISMATCH, 409);

  // ══ **الحالاتُ الطرفيّةُ لا تقبل مالاً متأخّراً** ══════════════════════
  //  والمكتملُ يقبله: العملُ وقع، والمبلغُ تأخّر عنه فحسب.
  if (String(wo.status) === "cancelled" || wo.admin_void_reversal_id !== null) {
    throw new DeviceEpisodeError(
      "أمر التصنيع ملغى أو مُبطَل إدارياً — لا يُقيَّد عليه مبلغ."
      + " صحّح العملية من «تصحيح / إلغاء العملية».", 409);
  }

  if (params.deviceEpisodeId !== null) {
    if (!episode) throw new DeviceEpisodeError(IDENTITY_MISMATCH, 409);
    //  **الحالاتُ المشروعةُ بعد بدء العمل** — ومنها المسلَّم.
    if (episode.status !== "in_manufacturing" && episode.status !== "delivered") {
      throw new DeviceEpisodeError(
        episode.status === "cancelled"
          ? "طلب الجهاز ملغى — لا يُقيَّد عليه مبلغ. صحّح العملية من «تصحيح / إلغاء العملية»."
          : "تغيّرت حالة طلب الجهاز — أعد فتح الصفحة", 409);
    }
    if (episode.adminVoidReversalId != null) {
      throw new DeviceEpisodeError(
        "طلب الجهاز مُبطَل إدارياً — لا يُقيَّد عليه مبلغ."
        + " صحّح العملية من «تصحيح / إلغاء العملية».", 409);
    }
    //  **ومسارُه هو مسارُ هذه المراجعة** — لا يُقيَّد مبلغُ «بلا معاينة»
    //  على حلقةٍ صارت على مسار المعاينة أو فقدت مسارَها.
    if (episode.servicePath !== "no_exam") throw new DeviceEpisodeError(IDENTITY_MISMATCH, 409);
    //  **وما طُلب من الحلقة نفسِها** — مصدرُ حقيقةِ الطلب (٠٦٠).
    if (params.requestedItem !== undefined
      && (episode.requestedItem ?? null) !== (params.requestedItem ?? null)) {
      throw new DeviceEpisodeError(
        "تغيّر الطلب المسجَّل على هذا الجهاز — راجع الملفّ إدارياً قبل قيد المبلغ", 409);
    }
    //  **وفرعُ الحلقة هو فرعُ العملية** — فلا يُنقَل مالُ عمليةٍ قديمة إلى
    //  فرعِ المريض الجديد لأنه انتقل بعد أن بدأ عملُه.
    if (locked.branchId !== null && params.branchId !== null
      && locked.branchId !== params.branchId) {
      throw new DeviceEpisodeError(IDENTITY_MISMATCH, 409);
    }
  }

  const [existingCase] = await tx.select().from(patientCases)
    .where(and(eq(patientCases.patientId, params.patientId),
      eq(patientCases.caseType, params.serviceType)));
  const resolvedCaseId = existingCase?.id ?? caseId;
  //  **وخيطُ الحلقة هو خيطُ الصفّ المعلَّق** — قيدٌ على خيطٍ آخر يبوّب
  //  البيعَ في قسمٍ لم يقع فيه.
  if (params.caseId != null && Number(params.caseId) !== Number(resolvedCaseId)) {
    throw new DeviceEpisodeError(IDENTITY_MISMATCH, 409);
  }
  if (episode && Number(episode.caseId) !== Number(resolvedCaseId)) {
    throw new DeviceEpisodeError(IDENTITY_MISMATCH, 409);
  }

  return {
    patientId: params.patientId,
    serviceType: params.serviceType,
    branchId: Number(wo.branch_id ?? existing.branchId ?? 0) || existing.branchId,
    workOrderId: Number(wo.id),
    //  **والخبيرُ الحاليُّ على الأمر هو الإسنادُ التشغيليُّ المعتمَد** —
    //  لا لقطةُ الإنشاء: إعادةُ إسنادٍ مشروعةٍ بعد الإرسال لا تُفشل المال.
    expertUserId: Number(wo.expert_user_id),
    episodeId: params.deviceEpisodeId,
    requestedItem: episode?.requestedItem ?? null,
    caseId: resolvedCaseId,
    priorCaseCost: existingCase?.cost || 0,
    priorCaseSource: existingCase?.costSource ?? null,
    priorTotalCost: existing.totalCost || 0,
    priorEpisodeAgreedCost: episode ? episode.agreedCost : 0,
    patient: existing,
  };
}

/**
 * ══ ② النصفُ الماليّ — **يُدخل المالَ ولا يُنشئ عملاً** ═══════════════
 *
 * `patients.total_cost` · كلفةُ الحالة · قيدُ الدفتر · كلفةُ الحلقة
 * المقيَّدة. **ولا أمرَ تصنيعٍ ولا انتقالَ حلقةٍ ولا سجلَّ عمل.**
 *
 * وينادِيه بابان: `assignManufacturing` لحظةَ البيع على مسار المعاينة،
 * واعتمادُ الطبيب على مسار «بلا معاينة» — **بالحساب نفسِه حرفاً**.
 */
export async function applyDeviceSaleFinancialsTx(tx: any, params: {
  operation: DeviceSaleFinancialBasis;
  cost: number;
  /**
   * **نصُّ القيد — اختياريٌّ، والنصُّ القديم افتراضُه لكلّ نداءٍ آخر.**
   *
   * كلُّ عمليات بيع الجهاز تصف نفسَها بنفس السطر العامّ («تخصيص طرف
   * صناعي»)، وهذا صحيحٌ حين تكون العمليةُ هي البيعَ نفسَه. لكنّ إلحاقَ
   * جزءٍ بجهازٍ **قائمٍ** قيد التصنيع ليس ذلك البيعَ — فيحتاج مَن يقرأ
   * الدفترَ لاحقاً سطراً يقول ماذا وقع فعلاً، لا نصّاً عاماً يُخمَّن.
   * **بلا حسابٍ ثانٍ ولا كاتبٍ ثانٍ**: الدالّةُ نفسُها، الحقولُ نفسُها،
   * فرقٌ في نصّ عرضٍ واحد فقط.
   */
  notes?: string;
}): Promise<{ patient: Patient; appliedDelta: number }> {
  const op = params.operation;
  const { patientId, serviceType, cost } = { ...op, cost: params.cost };

  // How the entered price moves patients.total_cost:
  // - New case, human-priced case, or price >= current case cost:
  //   delta semantics (total follows the price difference) — correct for
  //   the new flow (case 0 → total += price) and for explicit re-pricing.
  // - LEGACY trap: an 'auto' case that inherited the WHOLE old aggregate
  //   (migration 017 put total_cost on the device case of a device+physio
  //   patient, physio got 0). Entering the real device price there must
  //   NOT shrink total_cost by the physio share — instead the excess is
  //   parked back on the physio case and the total stays untouched.
  // الجهاز الحيّ يُحاسَب على حلقته، لا على تراكم الخيط. والفخّ التاريخي
  // أدناه لا يُطبَّق عليه أصلاً: هو علاجٌ لرقمٍ ورثته حالةٌ من ترحيل
  // ٠١٧، ولا شأن له بجهازٍ يُباع اليوم بهويّته.
  const hasEpisode = op.episodeId !== null;
  const episodeDelta = hasEpisode ? cost - op.priorEpisodeAgreedCost : 0;
  let totalDelta = hasEpisode ? episodeDelta : cost - op.priorCaseCost;
  if (!hasEpisode && op.priorCaseSource !== null && op.priorCaseSource !== "manual"
    && op.priorCaseCost > cost) {
    const [physioCase] = await tx.select().from(patientCases)
      .where(and(eq(patientCases.patientId, patientId), eq(patientCases.caseType, "physiotherapy")));
    if (physioCase) {
      await tx.update(patientCases)
        .set({ cost: (physioCase.cost || 0) + (op.priorCaseCost - cost), updatedAt: new Date() })
        .where(eq(patientCases.id, physioCase.id));
      totalDelta = 0;
    }
  }

  // ══ زيادةٌ ذرّية لا كتابةٌ مطلقة (المسار الجديد) ═══════════════════
  // قفل الخيط يُسلسل حلقات النوع الواحد، ولا يُسلسل نوعين: طرفٌ ومسندٌ
  // يُخصَّصان معاً يقفلان خيطين مختلفين ويتقدّمان جنباً إلى جنب. فلو
  // كتب كلٌّ منهما `المقروء + فرقه` لمحا آخرُهما بيعَ الأول. القاعدة
  // نفسها تجمع الآن، فلا قيمة مقروءة سلفاً تُكتب فوق قيمةٍ أحدث.
  const totalPatch: any = hasEpisode
    ? sql`GREATEST(0, COALESCE(${patients.totalCost}, 0) + ${episodeDelta})`
    : Math.max(0, op.priorTotalCost + totalDelta);
  const [patient] = await tx.update(patients).set({ totalCost: totalPatch })
    .where(eq(patients.id, patientId)).returning();

  // Ledger the APPLIED delta (after the zero clamp), signed — a downward
  // re-pricing is a real negative cost event and must date-stamp too.
  // وللجهاز الحيّ: فرقُ حلقته هو، لا فرقُ المجموع قبل/بعد — فذاك قد
  // يحمل زيادةَ معاملةٍ متزامنة فيُنسب بيعُ جهازٍ إلى جهازٍ آخر.
  const appliedDelta = hasEpisode
    ? episodeDelta
    : (patient.totalCost || 0) - op.priorTotalCost;
  if (appliedDelta !== 0) {
    await tx.insert(costEntries).values({
      patientId, branchId: op.branchId, amount: appliedDelta,
      source: "assign_manufacturing",
      //  قسمُ البيع هو حالةُ نوعِ الخدمة نفسها (ترحيل ٠٥٦) — فيفترق
      //  الطرفُ عن المسند في التقرير بدل أن يُجمعا في دلوٍ واحد.
      caseId: op.caseId,
      // القيد يحمل هوية الجهاز حين يكون البيع لجهازٍ حيّ. والمصدر
      // كما هو عمداً: تقاريرُ الأقسام تبوّب عليه، وتغييره يحرّك أرقاماً
      // لا علاقة لها بهذه المرحلة.
      deviceEpisodeId: op.episodeId,
      notes: params.notes
        ?? (serviceType === "prosthetic" ? "تخصيص طرف صناعي" : "تخصيص مسند طبي"),
    });
  }

  // الخيط تراكم: الجهاز الحيّ **يضيف** سعره ولا يستبدل ما قبله —
  // وبالجمع في القاعدة للسبب نفسه أعلاه. أمّا المسار القديم فيكتب
  // السعر كما كان يفعل دائماً.
  const caseCostPatch = hasEpisode
    ? sql`COALESCE(${patientCases.cost}, 0) + ${episodeDelta}`
    : cost;
  // A human priced the device — 'manual' keeps the cost floor away.
  await tx.update(patientCases)
    .set({ cost: caseCostPatch as any, costSource: "manual", updatedAt: new Date() })
    .where(eq(patientCases.id, op.caseId));

  //  والحلقةُ تسجّل **ما قُيِّد منها** الآن — لا قبل ذلك.
  if (op.episodeId !== null) {
    await setEpisodeAgreedCostTx(tx, { episodeId: op.episodeId, agreedCost: cost });
  }

  return { patient, appliedDelta };
}

/**
 * ══ إلحاقُ جزءٍ بجهازٍ كاملٍ قيد التصنيع بالفعل — لا حلقةٌ ثانية، ولا أمرٌ
 *    ثانٍ، والسعرُ **يُضاف** لا يُستبدَل ═══════════════════════════════════
 *
 * **⚠ (ترحيل ٠٧٣)** — الفقرةُ التالية تصف **لماذا وُلدت** هذه الدالّة، لا
 * وضعَ الحارس اليوم: `uq_pde_case_open` المذكور أدناه **رُفع** (قرارُ
 * المالك: أيّ عددٍ من عمليات الأجهزة المستقلّة لمريضٍ واحد في آنٍ واحد)،
 * و`startDeviceEpisodeTx` لم تعد ترفض حلقةً جديدة لمجرّد وجود حلقةٍ مفتوحة
 * أخرى. **لكنّ هذه الدالّةَ نفسَها لم تتغيّر بحرف**: الإلحاقُ يبقى خياراً
 * تجارياً صريحاً («هل هذا الجزء إضافة إلى الطرف الجاري تصنيعه؟») لا مخرجاً
 * قسرياً من حارسٍ زال — الموظّفُ الذي يجيب «نعم» يقصد فعلاً ضمّ هذا الجزء
 * إلى ذلك الجهاز بعينه، بصرف النظر عن وجود عملياتٍ أخرى مفتوحة أو غيابها.
 *
 * ══ الثغرةُ التي أغلقتها لحظةَ كتابتها ═══════════════════════════════════════
 * طرفٌ صناعيٌّ كاملٌ بيع بالأمس ودخل التصنيع (`patient_device_episodes.status
 * = 'in_manufacturing'`). واليوم يُشترى له جزءٌ إضافيّ (أدابتر مثلاً) لنفس
 * الجهاز بعينه. `createComponentSaleOperation` (`server/pending_charges/
 * store.ts`) كانت تحاول دائماً فتحَ **حلقةٍ جديدة** عبر `startDeviceEpisodeTx`
 * — والحارسُ الصحيح فيها (`uq_pde_case_open`: شراءٌ مفتوحٌ واحد لكل خيط)
 * يرفضها ٤٠٩ `active_device_operation` **حتماً**، لأن حلقة الجهاز الكامل ما
 * زالت مفتوحة. الحارسُ ذاتُه سليمٌ تماماً ولا يجوز إضعافه — المشكلة أن لا
 * مسارَ كان يفهم أن الطلبَ الجديد **لنفس الجهاز المفتوح بعينه** لا لجهازٍ
 * مستقلّ ثانٍ.
 *
 * ══ ولا التباسَ في الهُويّة أبداً ═══════════════════════════════════════════
 * `uq_pde_case_open` نفسُه هو ضمانُ عدم اللبس: **حلقةٌ مفتوحةٌ واحدة بالضبط**
 * ممكنةٌ لكل خيط. فحلقةٌ مفتوحةٌ قيد التصنيع لجهازٍ **كامل** هي الجهازُ
 * الوحيدُ الذي يمكن أن يعنيه طلبُ جزءٍ جديد الآن على هذا الخيط — لا حاجةَ
 * لسؤال «لأيّ جهاز؟». والمستدعي (`createComponentSaleOperation`) هو مَن
 * يحسم هذا الشرط (حلقةٌ مفتوحة، `in_manufacturing`، جهازٌ كامل) **قبل**
 * النداء إلى هذه الدالّة؛ وهي تُعيد التحقّق من كلّ شيءٍ تحت قفلها الخاصّ —
 * لا تثق بقرار المستدعي، بنفس عادة `loadDeviceSaleOperationTx` المجاورة.
 *
 * ══ ولا مسارَ يُشترَط (خلافاً لـ`loadDeviceSaleOperationTx`) ════════════════
 * تلك مبنيّةٌ لإكمال طابور «بلا معاينة» الموروث وتشترط `servicePath =
 * 'no_exam'` تحديداً. أمّا جهازٌ كاملٌ اشتُري «بالأمس» فيمرّ غالباً بمسار
 * المعاينة (`exam`) — والطرفُ الكاملُ لا يُباع بلا معاينةٍ أصلاً
 * (`noExamSaleRefusal`). فهذه الدالّة **لا تشترط مساراً بعينه**: ما يهمّها
 * هو أن الحلقة مفتوحةٌ، قيد التصنيع، ولجهازٍ كامل — بصرف النظر عن كيف
 * وصلت إلى هناك.
 *
 * ══ والسعرُ دلتا لا كتابةٌ مطلقة — نفسُ `applyDeviceSaleFinancialsTx` حرفاً
 *    بلا تعديلٍ فيها ═══════════════════════════════════════════════════════
 * تلك الدالّة تكتب `episode.agreed_cost = cost` (القيمةَ **المطلقةَ**
 * الممرَّرة)، وتحسب فرقَ المجموع/الحالة/الدفتر من `priorEpisodeAgreedCost`.
 * فتمريرُ سعر الجزء **وحده** ككلفةٍ كان سيُفسَّر «إعادةَ تسعير الجهاز إلى
 * سعر الجزء» — يمحو سعر الجهاز الأصليّ من `total_cost`/`patient_cases.cost`
 * بدل أن يُضاف إليه! **فالمستدعي هو مَن يجب أن يمرّر `agreedCost + سعر
 * الجزء`** كوسيطة `cost`، لا هذه الدالّة — وهذا بالضبط سببُ إرجاعها
 * `priorEpisodeAgreedCost` الحقيقيّ (كلفة الجهاز الحالية تحت القفل) بدل
 * صفرٍ مفترَض، كي يستطيع المستدعي حساب المجموع الصحيح.
 *
 * ══ ولا تنقل الحلقة ولا تفتح أمراً ثانياً ═══════════════════════════════════
 * **بلا `startEpisodeManufacturingTx`** (الحلقةُ `in_manufacturing` أصلاً) و
 * **بلا إدراجِ صفٍّ في `prosthetic_work_orders`** — تقرأ الأمرَ **النشط
 * القائم بالفعل** وتقفله فحسب. فمرحلةُ التصنيع الحالية لا تتحرّك بحرف.
 */
export async function loadInManufacturingDeviceOperationTx(tx: any, params: {
  patientId: number;
  serviceType: "prosthetic" | "medical_support";
  episodeId: number;
  /** الفرعُ الذي أذن له الطالبُ به — إذنٌ لا سلطة، مثل بقيّة هذه العائلة. */
  branchId: number | null;
}): Promise<DeviceSaleOperation & { currentStage: string }> {
  const [existing] = await tx.select().from(patients).where(eq(patients.id, params.patientId));
  if (!existing) throw new DeviceEpisodeError("المريض غير موجود", 404);
  if (existing.deletedAt) throw new DeviceEpisodeError(PATIENT_IN_TRASH_ERROR, 409);

  //  ══ **إعادةُ التحقّق الكاملة تحت القفل** — لا ثقةَ بقرار المستدعي ══════
  const { episode } = await lockCaseAndReadExactEpisode(tx, {
    patientId: params.patientId, serviceType: params.serviceType, episodeId: params.episodeId,
  });
  if (!episode || episode.status !== "in_manufacturing" || episode.requestedItem !== FULL_DEVICE) {
    throw new DeviceEpisodeError("تغيّرت حالة الجهاز — أعد فتح الصفحة", 409);
  }
  if (episode.adminVoidReversalId != null) {
    throw new DeviceEpisodeError("هذا الجهاز مُبطَلٌ إدارياً — لا يُلحَق به جزءٌ جديد", 409);
  }

  const wor = await tx.execute(sql`
    SELECT id, branch_id, patient_id, service_type, current_stage, expert_user_id,
           admin_void_reversal_id
      FROM prosthetic_work_orders
     WHERE device_episode_id = ${episode.id}
       AND status NOT IN ('completed', 'cancelled')
     FOR UPDATE
     LIMIT 1
  `);
  const wo = (wor.rows ?? [])[0];
  if (!wo) {
    throw new DeviceEpisodeError(
      "لم يُعثَر على أمر تصنيعٍ نشطٍ لهذا الجهاز — راجع الملفّ إدارياً", 409);
  }
  if (wo.admin_void_reversal_id !== null) {
    throw new DeviceEpisodeError("أمرُ تصنيع هذا الجهاز مُبطَلٌ إدارياً — لا يُلحَق به جزءٌ جديد", 409);
  }
  if (Number(wo.patient_id) !== params.patientId || String(wo.service_type) !== params.serviceType) {
    throw new DeviceEpisodeError("بيانات العملية لا تطابق أمر التصنيع المسجَّل", 409);
  }

  const actualBranchId = wo.branch_id === null || wo.branch_id === undefined
    ? null : Number(wo.branch_id);
  if (actualBranchId === null) {
    throw new DeviceEpisodeError(
      "تعذّر تحديد فرع هذه العملية من أمر التصنيع — راجع الإدارة قبل المتابعة", 409);
  }
  //  ══ **والفرعُ الفعليُّ يُقارَن بما أذن له الطالبُ** — نفسُ نمط بقيّة
  //  هذه العائلة؛ `null` يعني «لم يُؤذَن بفرعٍ بعينه» فلا شيءَ يُخالَف. ═══
  if (params.branchId !== null && params.branchId !== actualBranchId) {
    throw new DeviceEpisodeError(
      "تغيّر فرع هذه العملية بعد التحقّق منه — أعد تحميل الصفحة وحاول مجدداً", 409);
  }

  const [caseRow] = await tx.select().from(patientCases).where(eq(patientCases.id, episode.caseId));

  return {
    patientId: params.patientId, serviceType: params.serviceType, branchId: actualBranchId,
    workOrderId: Number(wo.id),
    //  **الخبيرُ الحاليُّ على الأمر** — لا يتغيّر بإلحاق جزء؛ إلحاقُ جزءٍ
    //  ليس إعادةَ إسناد.
    expertUserId: Number(wo.expert_user_id),
    episodeId: episode.id, requestedItem: episode.requestedItem, caseId: episode.caseId,
    priorCaseCost: caseRow?.cost ?? 0, priorCaseSource: caseRow?.costSource ?? null,
    priorTotalCost: existing.totalCost ?? 0,
    //  **كلفةُ الجهاز الحالية تحت القفل** — لا صفراً مفترَضاً؛ هذا ما يمنع
    //  المستدعي من محو سعر الجهاز عرضاً (الشرحُ الكامل أعلاه).
    priorEpisodeAgreedCost: episode.agreedCost,
    patient: existing,
    currentStage: String(wo.current_stage),
  };
}

export class DatabaseStorage implements IStorage {
  // Branches
  async getBranches(): Promise<Branch[]> {
    //  **بترتيب العرض الواحد** (طلبُ المالك ٢٠٢٦-١١-٢٢ — «في كلّ موقع في التطبيق»): بغداد أطراف ثمّ المركز ثمّ كربلاء ثمّ ذي قار
    //  ثمّ الموصل، والمغلقُ مؤقتاً آخراً (`shared/branch_order.ts`). كان بلا ترتيب فخرج الفرعُ المُعاد تسميتُه آخراً.
    return sortBranchesForDisplay(await db.select().from(branches));
  }
  async createBranch(insertBranch: InsertBranch): Promise<Branch> {
    const [branch] = await db.insert(branches).values(insertBranch).returning();
    return branch;
  }
  async getBranch(id: number): Promise<Branch | undefined> {
    const [branch] = await db.select().from(branches).where(eq(branches.id, id));
    return branch;
  }

  // Patients
  // Windowed reads for the detailed financial report: only rows since
  // `cutoff` (null = full history). Keeps that report fast as data grows.
  async getPatientsSince(branchId: number, cutoff: Date | null): Promise<Patient[]> {
    const conds = [eq(patients.branchId, branchId), activePatientDrizzle()];
    if (cutoff) conds.push(gte(patients.createdAt, cutoff));
    return await db.select().from(patients).where(and(...conds)).orderBy(desc(patients.createdAt));
  }
  //  **ومالُ المحذوف يخرج من كلّ قارئٍ تشغيليّ** (ترحيل ٠٦٨): الدفعةُ
  //  والزيارةُ وقيدُ الكلفة صفوفٌ باقيةٌ بايتاً، لكنها تُصفّى **بانضمامها
  //  إلى صفّ المريض** — فلا نسخةَ ثانية من حالة الحذف تنتشر في الجداول.
  async getPaymentsByBranchSince(branchId: number, cutoff: Date | null): Promise<Payment[]> {
    const conds = [eq(payments.branchId, branchId), belongsToActivePatientSql("payments")];
    if (cutoff) conds.push(gte(payments.date, cutoff));
    return await db.select().from(payments).where(and(...conds)).orderBy(desc(payments.date));
  }
  async getVisitsByBranchSince(branchId: number, cutoff: Date | null): Promise<Visit[]> {
    const conds = [eq(visits.branchId, branchId), isNull(visits.deletedAt),
      belongsToActivePatientSql("visits")];
    if (cutoff) conds.push(gte(visits.visitDate, cutoff));
    return await db.select().from(visits).where(and(...conds)).orderBy(desc(visits.visitDate));
  }
  // Dated cost-ledger rows for the daily report window (migration 033).
  async getCostEntriesByBranchSince(branchId: number, cutoff: Date | null) {
    const conds = [eq(costEntries.branchId, branchId), belongsToActivePatientSql("cost_entries"),
      sql`${costEntries.source} <> ${BALANCE_ONLY_COST_SOURCE}`];
    if (cutoff) conds.push(gte(costEntries.createdAt, cutoff));
    return await db.select().from(costEntries).where(and(...conds)).orderBy(desc(costEntries.createdAt));
  }
  // Lifetime paid per patient — one grouped query, for the "still owed"
  // column next to old-debt payments in the daily report.
  async getPaidTotalsByPatientIds(ids: number[]): Promise<Map<number, number>> {
    if (ids.length === 0) return new Map();
    const rows = await db.select({
      patientId: payments.patientId,
      total: sql<string>`COALESCE(SUM(${payments.amount}), 0)`,
    }).from(payments)
      .where(and(inArray(payments.patientId, ids), belongsToActivePatientSql("payments")))
      .groupBy(payments.patientId);
    return new Map(rows.map((r) => [r.patientId, Number(r.total)]));
  }
  // Whole-history totals for a branch via SQL aggregates (no row loading).
  async getBranchFinanceTotals(branchId: number): Promise<{
    totalCost: number; totalPatients: number; totalPaid: number; totalPayments: number;
  }> {
    const [pat, pay] = await Promise.all([
      //  **والمحذوفُ خارج المجاميع** (ترحيل ٠٦٨): ملفٌّ أخرجه المالكُ من
      //  النظام لا يبقى دَينُه في «إجمالي التكاليف» ولا مدفوعُه في الوارد.
      db.execute(sql`SELECT COUNT(*)::int AS n, COALESCE(SUM(total_cost),0)::bigint AS s FROM patients WHERE branch_id = ${branchId} AND deleted_at IS NULL`),
      db.execute(sql`SELECT COUNT(*)::int AS n, COALESCE(SUM(amount),0)::bigint AS s FROM payments pay WHERE pay.branch_id = ${branchId} AND ${belongsToActivePatientSql("pay")}`),
    ]);
    const p = pat.rows[0] as any, y = pay.rows[0] as any;
    return {
      totalCost: Number(p?.s ?? 0), totalPatients: Number(p?.n ?? 0),
      totalPaid: Number(y?.s ?? 0), totalPayments: Number(y?.n ?? 0),
    };
  }

  async getPatients(branchId?: number): Promise<Patient[]> {
    if (branchId) {
      return await db.select().from(patients)
        .where(and(eq(patients.branchId, branchId), activePatientDrizzle()))
        .orderBy(desc(patients.createdAt));
    }
    return await db.select().from(patients).where(activePatientDrizzle()).orderBy(desc(patients.createdAt));
  }

  /**
   * **السلّة** (ترحيل ٠٦٨) — الأحدثُ حذفاً أوّلاً، ضمن الفرع أو كلِّ الفروع.
   *
   * وهي القارئُ الوحيد الذي يقلب الشرط عمداً. `branchId` غيابُه = كلُّ
   * الفروع (المسؤولُ العام)، ووجودُه نطاقُ مديرِ الفرع أو الطبيب.
   */
  async getTrashedPatients(branchId?: number): Promise<Patient[]> {
    const conds = [isNotNull(patients.deletedAt)];
    if (branchId) conds.push(eq(patients.branchId, branchId));
    return await db.select().from(patients).where(and(...conds)).orderBy(desc(patients.deletedAt));
  }

  // Batch-fetch by ID set — used by display-time inference paths that
  // need patient flags (isAmputee / isPhysiotherapy / isMedicalSupport)
  // for a known list of payments to avoid an N+1 lookup.
  async getPatientsByIds(ids: number[]): Promise<Patient[]> {
    if (ids.length === 0) return [];
    return await db.select().from(patients)
      .where(and(inArray(patients.id, ids), activePatientDrizzle()));
  }

  // Independent cases for a patient (Phase 1). Each row is one specialty with
  // its own details, cost, and (via case_id) its own visits and payments.
  async getCasesByPatientId(patientId: number, tx?: any): Promise<PatientCase[]> {
    return await (tx ?? db).select().from(patientCases)
      .where(eq(patientCases.patientId, patientId))
      .orderBy(patientCases.id);
  }

  /**
   * أنواعُ حالاتِ دفعةِ مرضى — **دليلُ الانتماء للقسم**.
   *
   * والعلمُ وحده لا يكفي: حالةٌ تُخلَق أيضاً من أمر تصنيع أو دفعةٍ موسومة
   * (`shared/case_signals.ts`)، فمريضٌ بلا أعلامٍ قد يحمل حالةً حقيقية.
   * وعَدُّه «بلا قسم» لأن علمَه false إنذارُ جودةٍ كاذب.
   *
   * استعلامٌ واحد مجمَّع لا واحدٌ لكلّ مريض — القائمةُ تُقرأ بالآلاف.
   */
  async getCaseTypesByPatientIds(ids: number[]): Promise<Map<number, string[]>> {
    if (ids.length === 0) return new Map();
    const rows = await db.select({
      patientId: patientCases.patientId,
      caseType: patientCases.caseType,
    }).from(patientCases).where(inArray(patientCases.patientId, ids));
    const out = new Map<number, string[]>();
    for (const r of rows) {
      const arr = out.get(r.patientId);
      if (arr) arr.push(r.caseType);
      else out.set(r.patientId, [r.caseType]);
    }
    return out;
  }

  /**
   * حالةُ العلاج الطبيعي — تُقرأ إن وُجدت و**تُفتح إن لم توجد**.
   *
   * ══ لماذا الفتحُ لا البحثُ وحده ═══════════════════════════════════════
   * الاستشارةُ و«الخدمة الأخرى» والجلساتُ الإضافية **علاجٌ طبيعي بحكم
   * التصنيف**. وكان القيدُ يُحَلّ بـ`resolveCaseId` العامّة، فترجع أوّلَ
   * حالةٍ للمريض بترتيبها (أطراف ثمّ مساند ثمّ علاج) — فمريضُ أطرافٍ يشتري
   * استشارةً تُقيَّد استشارتُه **على قسم الأطراف**، ومريضٌ بلا حالةٍ يُنتج
   * قيداً بلا قسمٍ إطلاقاً. كلاهما كذبٌ على التقرير.
   *
   * فالحلُّ أن يوجد الخيطُ **قبل أن يتحرّك دينار**: حالةٌ صريحة بكلفةِ صفر،
   * تُملأ بالمال بعدها. ولا يُسقَط شيءٌ من حالاته الأخرى ولا يُمَسّ.
   *
   * ══ والعلمُ يُرفع معها ════════════════════════════════════════════════
   * `isPhysiotherapy` ليس زينة: `syncPatientCases` تشتقّ الحالاتِ منه،
   * والموزِّعُ يفتح «جلسات إضافية» به، و«الكلفة والجلسات» ترفضه بدونه.
   * فحالةٌ بلا علمٍ تصنع مريضاً نصفَه في القسم ونصفَه خارجه.
   *
   * ══ ولا كلفةَ تُخترع ═══════════════════════════════════════════════════
   * `cost: 0` و`costSource: 'auto'` — **نفسُ ما تنشئه `syncPatientCases`
   * حرفاً** لو كان العلم مرفوعاً منذ البدء. فأرضيّةُ الكلفة وحاملُها
   * وكلُّ ما يليها يتصرّف كما يتصرّف مع أيّ مريض علاجٍ طبيعي، ولا ديناميّةَ
   * جديدة تدخل النظام من هذا الباب.
   *
   * والقفلُ الاستشاري + `onConflictDoNothing` + إعادةُ القراءة: نداءان
   * متزامنان يخرجان بنفس الحالة الواحدة لا بحالتين.
   */
  //  `tx` اختيارية — حين يكون الفتحُ جزءاً من عمليةٍ أكبر (اعتمادُ خصمٍ على
  //  «خدمة جديدة» مثلاً) ينضمّ إلى معاملة مُستدعيه فيقع الفتحُ والمالُ معاً
  //  أو لا يقع شيء. ومَن لا يمرّر شيئاً يفتح معاملته كما كان دائماً.
  async ensurePhysiotherapyCase(
    patientId: number, outerTx?: any,
    actor?: { userId?: number | null; userName?: string | null },
    //  **فرعُ الحركة** (§4.gq): حالةٌ تُفتح من «خدمة جديدة» تولد في الفرع الذي باعها، لا في فرع تسجيل المريض —
    //  فمريضُ أطراف بغداد يشتري علاجاً طبيعياً في «مركز بغداد للعلاج الطبيعي» فتذهب معاينتُه إلى مركزه. وبلا فرعٍ ⟵ فرعُ التسجيل كما كان.
    actingBranchId?: number | null,
  ): Promise<number | null> {
    const body = async (tx: any) => {
      //  نفسُ قفل `syncPatientCases` (919) — فلا يتسابق الفتحُ مع مزامنةٍ
      //  جارية على المريض نفسه.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(919, ${patientId})`);
      const [p] = await tx.select().from(patients).where(eq(patients.id, patientId));
      if (!p) return null;

      //  ══ **والمغلقةُ تُفتَح قبل أن يُكتب عليها دينار** (§4.ar البندان ٤ و٣٣) ══
      //  مريضٌ أنهى علاجَه فأُغلق خيطُه، ثمّ عاد فاشترى «خدمة جديدة»: الشراءُ **هو**
      //  استئنافُ الخدمة. والقانونُ واحدٌ لكلّ الأبواب (`ensureCaseTx`) — مُدقَّقاً ومُعلَناً.
      const clean = (o: Record<string, any>) =>
        Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== ""));
      //  ══ **والقسمُ الجديد في فرع العلاج الطبيعيّ** (§4.gv د — قرارُ المالك ٢٠٢٦-١١-٢٢) ══
      //  «استشارة» أو «خدمة أخرى» أو «جلسات إضافية» من جلسة فرعٍ بلا علاجٍ طبيعيّ («بغداد أطراف» بعد الفصل) كانت تفتح القسمَ فيه، فلا
      //  يراه أخصائيّ. فالقسمُ **الغائب** يولد في فرع العلاج الطبيعيّ بالمدينة ويُتاح له الملفّ (`routeNewCaseBranchTx`)؛ والمالُ يبقى
      //  في فرع الحركة كما كان (`new_service/store.ts` — `opBranchId`). ولا فرعَ في المدينة ⟵ فرعُ الحركة كما كان.
      const home = await routeNewCaseBranchTx(tx, {
        patientId, caseType: "physiotherapy", actingBranchId: actingBranchId ?? p.branchId,
        actor: actor ?? {}, via: "«إضافة خدمة جديدة»",
      });
      const ensured = await ensureCaseTx(tx, {
        patientId, caseType: "physiotherapy", branchId: home.branchId,
        create: {
          cost: 0, costSource: "auto",
          //  نفسُ حقول `syncPatientCases` لحالة العلاج الطبيعي.
          details: clean({
            diseaseType: p.diseaseType, injuryType: p.injuryType, injuryArea: p.injuryArea,
            injuries: p.injuries, treatmentType: p.treatmentType,
          }),
        },
        reopen: { reason: "خدمة جديدة", actor },
      });
      //  العلمُ يُرفع مع الحالة فيتّسق الاثنان (وملفٌّ قديم حالتُه قائمةٌ وعلمُه منخفض كذلك).
      if (!p.isPhysiotherapy) {
        await tx.update(patients).set({ isPhysiotherapy: true }).where(eq(patients.id, patientId));
      }
      return ensured?.id ?? null;
    };
    return outerTx ? await body(outerTx) : await db.transaction(body);
  }

  /**
   * زيادةُ كلفةِ حالةٍ **بمعرّفها** لا باستنتاجٍ من وسمٍ نصّي.
   *
   * `addToCaseCost` تحلّ الحالةَ من الوسم، وهو الصواب حين يكون الوسمُ هو
   * كلَّ ما نملك. أمّا حين يكون القسمُ محسوماً بالتصنيف (استشارةٌ ⟶ علاجٌ
   * طبيعي) فالاستنتاجُ يفتح بابَ الخطأ بلا حاجة. و`patientId` في الشرط كي
   * لا تُعدَّل حالةُ مريضٍ آخر بمعرّفٍ مغلوط.
   */
  async addToCaseCostById(patientId: number, caseId: number, amount: number, tx?: any): Promise<void> {
    if (!(amount > 0)) return;
    const h = tx ?? db;
    const [c] = await h.select().from(patientCases)
      .where(and(eq(patientCases.id, caseId), eq(patientCases.patientId, patientId)));
    if (!c) return;
    await h.update(patientCases)
      .set({ cost: (c.cost || 0) + amount, updatedAt: new Date() })
      .where(eq(patientCases.id, caseId));
  }

  /**
   * تصحيحُ كلفةِ حالةٍ **مع الدفتر** — لا نصفَ كتابة (تحكّمُ اتّساق الكلفة،
   * 2026-08-30).
   *
   * ══ العطبُ الذي يغلقه ═════════════════════════════════════════════════
   * كانت تكتب `patient_cases.cost` وحده — بلا لمسِ `patients.total_cost`
   * وبلا قيدٍ في `cost_entries` (خلافاً لبابِ «تعديل مريض» الذي يكتب كليهما
   * عند نقطة الخنق في `updatePatient`). فالبابان يتحكّمان في رقمين
   * منفصلين لا رقمٍ واحد: السجلُّ والمحاسبةُ يقرآن `total_cost`، وعدّادُ
   * جلسات العلاج الطبيعي يفضّل `patient_cases.cost` عند وجوده — فتصحيحٌ من
   * هذا الباب يُصلح الثاني ويترك الأوّل منحرفاً، والعكسُ بالعكس تماماً.
   *
   * **بالجمع لا بالكتابة فوق** — نفسُ قاعدة «تصحيحُ سعر جهازٍ بعد البيع»
   * (القسم 4 في CLAUDE.md): الفرقُ بين القديم والجديد يُضاف على الإجماليّ
   * لا يستبدله، فتصحيحاتٌ أخرى وقعت على `total_cost` بعد إنشاء الحالة
   * (تخصيصٌ، خدمةٌ جديدة، زيارةٌ بكلفة) لا تُمحى بضغطةٍ هنا.
   *
   * معاملةٌ واحدة: قفلُ صفَّي الحالة والمريض معاً (`FOR UPDATE`) · تحديثُ
   * كلفة الحالة · تحديثُ `total_cost` بالدلتا (إن لم تكن صفراً) · قيدُ
   * دفترٍ واحدٌ موقَّعٌ بمصدرٍ مميَّز `case_cost_edit` — أو لا شيء. **ولا
   * مساسَ بالدفعات إطلاقاً.**
   */
  /**
   * `tx` اختياريّ (§4.hh التكملة ٣): قلمُ «التكلفة» واعتمادُ «طلب تعديل التكلفة» يكتبان من `applyCaseCostEditTx` داخل معاملةٍ واحدة مع حرّاسهما
   * وسطر التدقيق — فتنضمّ إليها بدل فتح معاملتها. **والجسمُ لم يتغيّر حرفاً** — والمستدعون بلا `tx` على سلوكهم.
   */
  async updateCaseCost(
    patientId: number, caseId: number, cost: number, outerTx?: any,
  ): Promise<{ case: PatientCase; totalCost: number } | undefined> {
    const body = async (tx: any) => {
      const locked = await tx.execute(sql`
        SELECT pc.cost AS case_cost, COALESCE(pc.branch_id, p.branch_id) AS branch_id, p.total_cost
          FROM patient_cases pc
          JOIN patients p ON p.id = pc.patient_id
         WHERE pc.id = ${caseId} AND pc.patient_id = ${patientId}
         FOR UPDATE
      `);
      const row = (locked.rows ?? [])[0] as any;
      if (!row) return undefined;

      const oldCaseCost = Number(row.case_cost) || 0;
      const oldTotalCost = Number(row.total_cost) || 0;
      //  **قيدُ الفرق على فرع القسم لا فرع التسجيل** (§4.gq): مريضُ أطراف بغداد الذي قسمُه الطبيعيّ في مركزه يُعدَّل
      //  ثمنُ علاجه هناك — فكان الفرقُ يُقيَّد على بغداد ويبقى دينُ المركز كما هو. وبلا فرعٍ للحالة ⟵ فرعُ التسجيل كما كان.
      const branchId = Number(row.branch_id);
      const delta = cost - oldCaseCost;

      const [updatedCase] = await tx.update(patientCases)
        .set({ cost, costSource: "manual", updatedAt: new Date() })
        .where(and(eq(patientCases.id, caseId), eq(patientCases.patientId, patientId)))
        .returning();

      let totalCost = oldTotalCost;
      if (delta !== 0) {
        const [updatedPatient] = await tx.update(patients)
          .set({ totalCost: oldTotalCost + delta })
          .where(eq(patients.id, patientId))
          .returning({ totalCost: patients.totalCost });
        totalCost = updatedPatient?.totalCost ?? (oldTotalCost + delta);
        await tx.insert(costEntries).values({
          patientId, branchId, amount: delta, source: "case_cost_edit", caseId,
        });
      }

      return { case: updatedCase!, totalCost };
    };
    return outerTx ? await body(outerTx) : await db.transaction(body);
  }

  // Ensure a patient_cases row exists for each active case flag, copying the
  // type-specific detail fields. Preserves existing case costs; only the very
  // first case-set gets the patient's total_cost (on the highest-priority
  // case: prosthetic > medical_support > physiotherapy). Idempotent.
  //
  // A patient "has" a case type if ANY of these signals is present, so a طرف
  // recorded only as a work order (or أطراف-tagged payments) surfaces even when
  // the is_amputee flag was never set:
  //   flag  OR  a work order of that service type  OR  a payment tagged for it.
  // Per-case cost is recovered from the "تكلفة: X" markers left by add-case-type
  // / new-service, so e.g. a 5M prosthetic added to a physio patient moves out
  // of the physio case into the prosthetic case — sum(case.cost) stays exactly
  // total_cost. The patient FLAGS and total_cost are NEVER changed here, so the
  // aggregate/financial reports (which count by flag + total_cost) are untouched.
  // Idempotent: only missing cases are created; existing case costs are moved
  // only for the cases created in THIS call.
  /**
   * `tx` اختياريّ (متابعةُ تحكّم تصحيح الدفعات، القسم ب، 2026-08-29):
   * حين يُمرَّر تنضمّ هذه الدالّةُ إلى معاملة المستدعي بدل فتح معاملتها
   * الخاصّة — يحتاجه `reattachPaymentCase` الصارم كي يصير إعادةُ إسناد
   * حالةِ الدفعة جزءاً من نفس معاملة تصحيح الدفعة (عكسُ القيد وتطبيقُها
   * وقيدُها الجديد وحالةُ الطلب)، فتسقط كلُّها معاً أو تنجح معاً. **وكلُّ
   * الجسم أدناه لم يتغيّر حرفاً واحداً** — كان مكتوباً أصلاً بمعامل `tx`
   * داخل `db.transaction` نفسِه، فتغليفُه بدالّةٍ مسمّاة هو التعديلُ
   * الوحيد. المستدعون القدامى (بلا `tx`) يحصلون على السلوك نفسِه تماماً.
   */
  async syncPatientCases(patientId: number, tx?: any): Promise<void> {
    // ONE transaction + a per-patient advisory lock. Concurrent syncs for the
    // same patient (backfill loop + a payment retag + a merge) previously
    // interleaved ~10 autocommitted statements — the check-then-insert on case
    // rows could duplicate, and cost moves could half-apply. The xact-scoped
    // advisory lock serializes syncs per patient; the unique index from
    // migration 020 (+ onConflictDoNothing) is the database-level backstop.
    const body = async (tx: any) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(919, ${patientId})`);
    const [p] = await tx.select().from(patients).where(eq(patients.id, patientId));
    if (!p) return;
    const clean = (o: Record<string, any>) =>
      Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== ""));

    // ---- signals -----------------------------------------------------------
    const wos: { st: string }[] = await tx.select({ st: prostheticWorkOrders.serviceType }).from(prostheticWorkOrders).where(eq(prostheticWorkOrders.patientId, patientId));
    const pays: { tag: string | null }[] = await tx.select({ tag: payments.paymentTreatmentType }).from(payments).where(eq(payments.patientId, patientId));
    const hasWO = (st: string) => wos.some((w) => w.st === st);
    //  من جدول الأسعار نفسِه — نوعٌ يُضاف هناك يُقرأ هنا بلا لمسة؛ **وكلُّ نوعٍ يُعرف** (§4.fx): دفعةُ «تمارين مع أجهزة» القديمة علاجٌ طبيعيّ.
    const PHYSIO_TAGS = new Set(PHYSIO_KNOWN_TREATMENT_TYPES);
    // Tags can be COMPOUND ("روبوت، أطراف صناعية") when one receipt mixes
    // services — match by containment/split, never by exact equality.
    const hasTag = (pred: (t: string) => boolean) => pays.some((x) => x.tag && pred(x.tag));
    const tagParts = (t: string) => t.split(/[،,]/).map((x) => x.trim()).filter(Boolean);
    // The rule lives in shared/case_signals.ts so it can be tested without a
    // database — see `npm run test:case-signals`. In short: flags, work orders
    // and tagged payments always count; a service's own detail column counts
    // only for a patient with no classification at all (the legacy rescue),
    // because for a classified patient it is just what the registration form
    // left behind when the service type was switched.
    const want = wantedServices({
      isAmputee: !!p.isAmputee,
      isMedicalSupport: !!p.isMedicalSupport,
      isPhysiotherapy: !!p.isPhysiotherapy,
      hasProstheticWorkOrder: hasWO("prosthetic"),
      hasSupportWorkOrder: hasWO("medical_support"),
      hasProstheticTag: hasTag((t) => t.includes("أطراف صناعية")),
      hasSupportTag: hasTag((t) => t.includes("مساند طبية")),
      hasPhysioTag: hasTag((t) => tagParts(t).some((x) => PHYSIO_TAGS.has(x))),
      hasProstheticDetails: !!p.prostheticType || !!p.amputationSite,
      hasSupportDetails: !!p.supportType,
    });
    const wantProsthetic = want.prosthetic;
    const wantSupport = want.medical_support;
    const wantPhysio = want.physiotherapy;

    // ---- per-service cost from "تكلفة: X" markers --------------------------
    // Soft-deleted visits are excluded: a deleted add-case-type marker must not
    // keep moving money between cases.
    const markers = await tx.select({ notes: visits.notes }).from(visits)
      .where(and(eq(visits.patientId, patientId), isNull(visits.deletedAt)));
    const parseCost = (s: string | null) => { const m = (s || "").match(/تكلفة:\s*([\d,]+)/); return m ? Number(m[1].replace(/,/g, "")) : 0; };
    let prostheticMarkerCost = 0, supportMarkerCost = 0;
    for (const mk of markers) {
      const c = parseCost(mk.notes); if (!c) continue;
      if ((mk.notes || "").includes("أطراف")) prostheticMarkerCost += c;
      else if ((mk.notes || "").includes("مساند")) supportMarkerCost += c;
    }

    const preExisting: PatientCase[] = await tx.select().from(patientCases).where(eq(patientCases.patientId, patientId));
    const has = (t: string) => preExisting.some((c) => c.caseType === t);
    const firstEver = preExisting.length === 0;
    const otherCosts = (wantProsthetic ? prostheticMarkerCost : 0) + (wantSupport ? supportMarkerCost : 0);
    // On a first-ever sync the remainder (base cost) lands on the primary case.
    const primaryType = wantProsthetic ? "prosthetic" : wantSupport ? "medical_support" : "physiotherapy";

    const detailsFor = (t: string) => t === "prosthetic" ? clean({
      amputationSite: p.amputationSite, prostheticType: p.prostheticType, siliconType: p.siliconType,
      siliconSize: p.siliconSize, suspensionSystem: p.suspensionSystem, footType: p.footType,
      footSize: p.footSize, kneeJointType: p.kneeJointType, injurySide: p.injurySide,
      injuryCause: p.injuryCause, injuryDate: p.injuryDate, injuryType: p.injuryType,
    }) : t === "medical_support" ? clean({
      supportType: p.supportType, injurySide: p.injurySide, injuryCause: p.injuryCause, injuryDate: p.injuryDate,
    }) : clean({
      diseaseType: p.diseaseType, injuryType: p.injuryType, injuryArea: p.injuryArea, injuries: p.injuries, treatmentType: p.treatmentType,
    });

    const markerCostOf = (t: string) => t === "prosthetic" ? prostheticMarkerCost : t === "medical_support" ? supportMarkerCost : 0;
    let movedFromHolder = 0;
    const create = async (t: string) => {
      if (has(t)) {
        //  ══ **والمغلقةُ تُفتَح، ولا تُستنسَخ** ═══════════════════════════
        //  الخدمةُ مطلوبةٌ الآن (`want…` هي ما استدعى هذه الدالّة)، والصفُّ
        //  موجودٌ لكنه مغلق. فيُفتَح **هو** — لا صفٌّ ثانٍ (الفهرسُ الفريد
        //  يمنعه، وهو الصواب: كلُّ التاريخ مربوطٌ بهذا المعرّف). ولا تُمَسّ
        //  كلفتُه ولا تفاصيلُه، فحسابُ `movedFromHolder` أدناه لا يتحرّك:
        //  الفتحُ ليس إنشاءً ولا يحرّك ديناراً.
        //  ══ **والمزامنةُ لا تفتح المغلقة** (§4.ar البند ٣ — قرارُ المالك «أ») ══
        //  كانت تفتحها هنا — والإغلاقُ لا يُطفئ العَلَم، فكلُّ مزامنةٍ (دمجُ ملفّين، إعادةُ وسم دفعة،
        //  تنقيحُ معاينة) كانت تفتح **كلَّ** قسمٍ مغلقٍ عَلَمُه مرفوع، بصمت. فصار الفتحُ في أبواب عودة
        //  المريض لخدمةٍ وحدها، مُدقَّقاً (`reopenClosedCaseAuditedTx`)، والمزامنةُ تُبقي المغلقَ مغلقاً.
        return;
      }
      let cost = markerCostOf(t);
      if (firstEver && t === primaryType) cost = Math.max(0, (p.totalCost || 0) - otherCosts);
      else if (!firstEver && cost > 0) movedFromHolder += cost; // moving this out of the pre-existing holder
      // onConflictDoNothing: if a concurrent path already created this case
      // (unique index uq_patient_cases_patient_type), keep the existing row.
      //  **`reopen: false`** — المزامنةُ لا تفتح مغلقاً (البند ٣)، والقانونُ نفسُه لكلّ الأبواب (البند ٣٣).
      const ensured = await ensureCaseTx(tx, {
        patientId, caseType: t, branchId: p.branchId,
        create: { cost, details: detailsFor(t) }, reopen: false,
      });
      // If the insert was skipped, the marker cost was NOT placed on a new
      // case — undo its contribution so the holder isn't debited for it.
      if (!ensured?.created && !firstEver && cost > 0) movedFromHolder -= cost;
    };
    if (wantProsthetic) await create("prosthetic");
    if (wantSupport) await create("medical_support");
    if (wantPhysio) await create("physiotherapy");

    // Move the recovered marker cost OUT of the pre-existing case that holds the
    // total (usually the physio case created by the migration), preserving the
    // sum. A manually-priced holder is NEVER debited by automation.
    if (!firstEver && movedFromHolder > 0) {
      const holder = [...preExisting].filter((c) => c.costSource !== "manual").sort((a, b) => (b.cost || 0) - (a.cost || 0))[0];
      if (holder) await tx.update(patientCases).set({ cost: Math.max(0, (holder.cost || 0) - movedFromHolder), updatedAt: new Date() }).where(eq(patientCases.id, holder.id));
    }

    // ---- re-attribute tagged payments/markers to their real case -----------
    const cases: PatientCase[] = await tx.select().from(patientCases).where(eq(patientCases.patientId, patientId));
    const idOf = (t: string) => cases.find((c) => c.caseType === t)?.id ?? null;
    const prosId = idOf("prosthetic"), supId = idOf("medical_support");
    // Payments: containment match so compound tags ("روبوت، أطراف صناعية")
    // still reach the device case (prosthetic wins over support on a payment
    // carrying both — a broken receipt anyway).
    // Visits: ONLY unattributed rows (case_id IS NULL) may be re-homed by the
    // notes keyword — an attributed physiotherapy visit whose notes merely
    // mention "الأطراف" must never be stolen onto the device case (confirmed
    // bug: it was re-stolen on every sync even after manual correction).
    if (prosId) {
      await tx.update(payments).set({ caseId: prosId }).where(and(eq(payments.patientId, patientId), sql`${payments.paymentTreatmentType} LIKE '%أطراف صناعية%'`));
      await tx.update(visits).set({ caseId: prosId }).where(and(eq(visits.patientId, patientId), isNull(visits.caseId), sql`${visits.notes} LIKE '%أطراف%'`));
    }
    if (supId) {
      await tx.update(payments).set({ caseId: supId }).where(and(eq(payments.patientId, patientId), sql`${payments.paymentTreatmentType} LIKE '%مساند طبية%'`, sql`${payments.paymentTreatmentType} NOT LIKE '%أطراف صناعية%'`));
      await tx.update(visits).set({ caseId: supId }).where(and(eq(visits.patientId, patientId), isNull(visits.caseId), sql`${visits.notes} LIKE '%مساند%'`));
    }

    // Any still-unattributed rows (caseId IS NULL) — e.g. physio/untagged rows,
    // or rows whose case link was cleared during a merge — attach to the physio
    // case, or the primary case if there is none. Guarantees every visit/payment
    // shows under a case instead of vanishing from all per-case views.
    const fallbackId = idOf("physiotherapy") ?? idOf("prosthetic") ?? idOf("medical_support") ?? cases[0]?.id ?? null;
    if (fallbackId) {
      await tx.update(payments).set({ caseId: fallbackId }).where(and(eq(payments.patientId, patientId), isNull(payments.caseId)));
      await tx.update(visits).set({ caseId: fallbackId }).where(and(eq(visits.patientId, patientId), isNull(visits.caseId)));
    }

    // ---- cost floor: a case can never cost LESS than what was paid into it --
    // The app never stored a per-service price (work orders carry no cost), so
    // the truest recorded figure for what a طرف/مسند cost is the money recorded
    // against it. "paid ≤ cost" is a domain truth: you can't pay more than the
    // price. So any طرف/مسند case whose cost sits below its attributed paid total
    // (e.g. a fully-paid 7M طرف left at cost 0 because the total landed on the
    // physio holder) is raised to that paid total, and the difference is moved
    // OUT of the physio/auto holder. total_cost and the patient flags are NEVER
    // touched here → the aggregate/financial reports stay byte-identical.
    // HUMAN PRICING WINS: a case whose cost_source is 'manual' (per-case ✏️ /
    // تخصيص / add-case-type) is never raised NOR drained by the floor.
    const finalCases: PatientCase[] = await tx.select().from(patientCases).where(eq(patientCases.patientId, patientId));
    if (finalCases.length > 0) {
      const paidRows = await tx.select({ caseId: payments.caseId, amount: payments.amount })
        .from(payments).where(eq(payments.patientId, patientId));
      const paidByCase = new Map<number, number>();
      for (const r of paidRows) if (r.caseId) paidByCase.set(r.caseId, (paidByCase.get(r.caseId) || 0) + (r.amount || 0));
      // ONLY the physiotherapy (auto) case may fund a move — an explicitly
      // priced device must never be silently drained to cover another
      // device's shortfall. Device cases are RAISE-ONLY targets.
      const holder = finalCases.find((c) => c.caseType === "physiotherapy" && c.costSource !== "manual") ?? null;
      // Every auto device case is ALWAYS raised to its full paid amount —
      // even with no holder to fund the move (e.g. a device-only patient
      // whose aggregate was never priced: cost 0 with real payments used to
      // display "التكلفة: 0" forever). The holder is only debited for what it
      // actually has; an un-fundable remainder is honest new information
      // (money was taken without pricing), not an error.
      let holderCost = holder ? (holder.cost || 0) : 0;
      for (const c of finalCases) {
        if (holder && c.id === holder.id) continue;
        if (c.costSource === "manual") continue; // human pricing is untouchable
        if (c.caseType === "physiotherapy") continue; // the floor prices devices only
        const paid = paidByCase.get(c.id) || 0;
        const shortfall = paid - (c.cost || 0);
        if (shortfall > 0) {
          await tx.update(patientCases).set({ cost: (c.cost || 0) + shortfall, updatedAt: new Date() }).where(eq(patientCases.id, c.id));
          if (holder) holderCost = Math.max(0, holderCost - shortfall);
        }
      }
      if (holder && holderCost !== (holder.cost || 0)) {
        await tx.update(patientCases).set({ cost: holderCost, updatedAt: new Date() }).where(eq(patientCases.id, holder.id));
      }
    }
    };
    return tx ? await body(tx) : await db.transaction(body);
  }

  // Post-exam physiotherapy pricing («الكلفة والجلسات» from the registry —
  // the physio mirror of assignManufacturing): bumps the patient's totalCost
  // by the server-computed amount, records the plan (treatmentType, total
  // sessions), and tops up the physiotherapy case cost by the SAME amount so
  // sum(case costs) stays in step. One transaction.
  async pricePhysiotherapy(patientId: number, params: {
    /** `giftLine`: سطرُ «منها مهداة» (§4.ht) — يُكتب له صفُّ هدية؛ لا تبرّعُ الخدمة كلِّها (`isFree` وحده). */
    entries: { treatmentType: string; sessionCount: number; isFree?: boolean; giftLine?: boolean }[];
    totalCost: number;
    totalSessions: number;
    treatmentType: string;
    /**
     * معاملةُ المُستدعي، إن كان التسعير جزءاً من عمليةٍ أكبر.
     *
     * اعتمادُ خصمٍ على علاجٍ طبيعي يجب أن ينتج **قرارَ الاعتماد والتسعيرَ
     * معاً أو لا شيء**: صفُّ خصمٍ يقول «معتمَد» بلا كلفةٍ كُتبت كذبةٌ في
     * الشاشة، وكلفةٌ كُتبت بلا صفٍّ يفسّرها ثقبٌ في التدقيق. فيمرّر
     * مُستدعيه معاملته فيصيران حدثاً واحداً — **بلا نسخ منطق التسعير،
     * وبلا تغيّرٍ لأي مُستدعٍ قائم**: مَن لا يمرّر شيئاً يفتح معاملته
     * كما كان دائماً.
     */
    tx?: DbTransactionLike;
      /** **فرعُ الحركة** (§4.ax) — غيابُه = فرعُ تسجيل المريض كما كان. */
    branchId?: number | null;
}): Promise<Patient> {
    const body = async (tx: any) => {
      //  ══ **وكلُّ كاتبٍ للخطة يقفل صفَّ المريض أوّلاً** (تصحيحُ مراجعةٍ
      //  لاحقة) ═════════════════════════════════════════════════════════
      //  هذه الدالّةُ قراءةٌ‑تعديلٌ‑كتابةٌ على `physio_plan` أيضاً. فتسعيرٌ
      //  يقرأ خطةَ عشرٍ بينما معاملةُ هديّةٍ تكتب ثلاثَ عشرة، ثمّ ينتظرها
      //  ويكتب «العشرَ القديمة + الجديد» — **فتضيع الهديّةُ وصفُّها باقٍ**.
      //  فالقفلُ هو قفلُ `adjustPhysioPlanForGift` نفسُه، فيتسلسلان.
      const [existing] = await tx.select().from(patients).where(eq(patients.id, patientId)).for("update");
      if (!existing) throw new Error("المريض غير موجود");
      if (existing.deletedAt) throw new Error(PATIENT_IN_TRASH_ERROR);
      // Remember HOW MANY sessions were sold, not just their price (036). The
      // page's counter measures visits against this; before it existed the
      // counts were computed, charged for, and then discarded — so a priced
      // patient read "0 sessions purchased" and went negative on first visit.
      //
      // If this patient has NO plan yet but DOES have session-bearing payments
      // (a per-session veteran buying his first package), the plan starts from
      // that payment history — the counter reads the plan alone once one
      // exists, so a plan of only the new package would erase his old sessions
      // and flip the counter negative: the exact ذي قار failure, through the
      // pricing door instead of the new-service door.
      let base = existing.physioPlan;
      if (!Array.isArray(base) || base.length === 0) {
        const priorPayments = await tx
          .select({ id: payments.id, type: payments.paymentTreatmentType, n: payments.sessionCount, returned: payments.returnedSessions,
            isFree: payments.isFreeSessions, date: payments.date })
          .from(payments)
          .where(eq(payments.patientId, patientId));
        //  **الصفوفُ المستورَدة تُحسَب مرّةً واحدة ثمّ تُوسَم بأعيانها** —
        //  `physioPlanKeyForPayment` هي قاعدةُ هذه البذرة نفسُها، فما دخل
        //  الخطةَ هو بالضبط ما يُوسَم، ولا شرطَ SQL ثانٍ ينحرف عنها.
        const seeded = (priorPayments as { id: number; type: string | null; n: number | null }[])
          .map((r) => ({ id: r.id, key: physioPlanKeyForPayment(r.type, r.n ?? 0), sessionCount: r.n ?? 0 }))
          .filter((r): r is { id: number; key: string; sessionCount: number } => r.key !== null);
        const legacy = seeded.map((r) => ({ treatmentType: r.key, sessionCount: r.sessionCount }));
        base = legacy.length > 0 ? mergePhysioPlan(null, legacy) : null;
        //  **والمُرجَعُ باسترجاعٍ معتمَد يُطرح من البذرة** (ترحيل ١٩٣، §4.fz) — وإلّا أحيا التسعيرُ ما أُرجع.
        const returnedRows = (priorPayments as { returned: { treatmentType: string; sessionCount: number }[] | null }[])
          .flatMap((r) => (Array.isArray(r.returned) ? r.returned : []));
        if (base && returnedRows.length) {
          const by: Record<string, number> = {};
          for (const e of base) by[e.treatmentType] = (by[e.treatmentType] ?? 0) + e.sessionCount;
          for (const r of returnedRows) {
            const k = physioPlanKeyForPayment(r?.treatmentType, 1);
            if (k && k in by) by[k] = Math.max(0, by[k] - Math.max(0, Math.floor(Number(r?.sessionCount) || 0)));
          }
          base = Object.keys(by).filter((k) => by[k] > 0).map((k) => ({ treatmentType: k, sessionCount: by[k] }));
        }
        //  ══ **وما استوردَته الخطةُ صار فيها فعلاً — فيُوسَم** ════════════
        //  البذرةُ أعلاه تسحب **كلَّ** دفعةٍ حاملةٍ لجلسات، ومنها الهدايا.
        //  فهديّةُ مريضِ المفرد كانت موسومةً `false` («مُنحت ولم تُقيَّد»)،
        //  وتبقى كذلك بعد أن صارت في الخطة — فحذفُها لاحقاً لا يطرح منها
        //  شيئاً وجلساتُها تبقى في العدّاد إلى الأبد.
        //  **والمدفوعُ يُوسَم كالمُهدى**: البذرةُ لا تفرّق بينهما، فكلاهما
        //  صار في الخطة حقّاً. ووسمُ المُهدى وحده كان يترك صفّاً مدفوعاً
        //  مستورَداً يُقرأ «ليس في الخطة» — فتصحيحُه إلى «مجاني» لاحقاً
        //  **يُضيف جلساته مرّةً ثانية** وهي فيها أصلاً.
        //  **والوسمُ بالمعرّفات لا بشرطِ نوع**: شرطٌ يقيس بقائمة الأنواع
        //  المعروفة كان يترك صفّاً **بلا نوعٍ مسجَّل** مستورَداً في دلو «غير
        //  محدد» بـ`plan_credited = NULL` — فحذفُه لاحقاً لا يطرح منه شيئاً
        //  وجلساتُه تبقى في العدّاد إلى الأبد. و«استشارة طبية» تسقط من
        //  `seeded` أصلاً فلا تُوسَم.
        //  **وما أكله استرجاعٌ لا يُوسَم — وحده** (مراجعتا Codex): الوسمُ «كلُّ جلسات هذا الصفّ في الخطّة». فالمُرجَعُ يُوزَّع على صفوف
        //  نوعه — المدفوعُ قبل المُهدى والأحدثُ أوّلاً (ما يُستردّ آخرُ ما اشتُري) — وما أكله كلَّه أو بعضَه يبقى بلا وسم فتصحيحُه لا يمسّ
        //  الخطّة؛ وبقيّةُ صفوف النوع موسومةٌ كما كانت، فتصحيحُها يُنقص الخطّةَ ويزيدها بقاعدتها. (وجزءُ صفٍّ لا يُعبَّر عنه بعلَمٍ واحد.)
        //  **وكلُّ استرجاعٍ يأكل ممّا وُجد يومَ اعتماده وحده** (مراجعة Codex الرابعة): صفُّ الاسترجاع يُكتب في معاملة الاعتماد،
        //  فما معرّفُه أصغرُ هو بالضبط ما كان في القاعدة حينها؛ وشراءٌ بعده لا يُحمَّل استرجاعاً سبقه. والاستردادات بترتيب كتابتها،
        //  وما بقي من صفٍّ أكل بعضَه استرجاعٌ يأكله التالي.
        const consumed = new Set<number>();
        const meta = new Map((priorPayments as { id: number; isFree: boolean | null; date: Date | string | null }[])
          .map((r) => [r.id, r]));
        const room = new Map(seeded.map((r) => [r.id, r.sessionCount]));
        const refunds = (priorPayments as { id: number; returned: { treatmentType: string; sessionCount: number }[] | null }[])
          .filter((p) => Array.isArray(p.returned) && p.returned.length > 0)
          .sort((a, b) => a.id - b.id);
        for (const rf of refunds) {
          const left: Record<string, number> = {};
          for (const r of rf.returned!) {
            const k = physioPlanKeyForPayment(r?.treatmentType, 1);
            if (k) left[k] = (left[k] ?? 0) + Math.max(0, Math.floor(Number(r?.sessionCount) || 0));
          }
          for (const k of Object.keys(left)) {
            const rows = seeded.filter((r) => r.key === k && r.id < rf.id && (room.get(r.id) ?? 0) > 0).sort((a, b) => {
              const fa = meta.get(a.id)?.isFree ? 1 : 0, fb = meta.get(b.id)?.isFree ? 1 : 0;
              if (fa !== fb) return fa - fb;
              const da = new Date(meta.get(a.id)?.date ?? 0).getTime(), db2 = new Date(meta.get(b.id)?.date ?? 0).getTime();
              return db2 - da || b.id - a.id;
            });
            for (const r of rows) {
              if (left[k] <= 0) break;
              const take = Math.min(left[k], room.get(r.id) ?? 0);
              room.set(r.id, (room.get(r.id) ?? 0) - take);
              consumed.add(r.id);
              left[k] -= take;
            }
          }
        }
        const credited = seeded.filter((r) => !consumed.has(r.id));
        if (credited.length > 0) {
          await tx.update(payments).set({ planCredited: true })
            .where(inArray(payments.id, credited.map((r) => r.id)));
        }
      }
      const plan = mergePhysioPlan(base, params.entries);
      const [updated] = await tx.update(patients).set({
        totalCost: (existing.totalCost || 0) + params.totalCost,
        // The plan text carries the counts too, so the file reads
        // «روبوت (10 جلسات)» instead of a bare type name.
        treatmentType: describePhysioPlan(plan) || params.treatmentType,
        physioPlan: plan,
      }).where(eq(patients.id, patientId)).returning();
      //  الحالةُ تُقرأ **قبل** القيد لا بعده: القيدُ يحمل قسمَه (ترحيل ٠٥٦)،
      //  وقسمُ التسعير هو حالةُ العلاج الطبيعي بعينها.
      //  **وتسعيرُ جلساتٍ على قسمٍ مغلق يفتحه مُدقَّقاً** (§4.ar البندان ٣ و٣٣): بيعُ جلساتٍ عودةٌ للخدمة، وكانت الكلفةُ
      //  تُكتب على القسم المغلق فلا يراها عدّادُ الجلسات. (المستخدمُ في سطر تدقيق نقطة التسعير نفسِها.) والحالةُ
      //  تُضمَن **قبل** القيد: القيدُ يحمل قسمَه (ترحيل ٠٥٦)، وكان قيدُ مريضٍ بلا حالةٍ يُكتب بلا قسم.
      const physioCase = (await ensureCaseTx(tx, {
        patientId, caseType: "physiotherapy", branchId: params.branchId ?? existing.branchId,
        create: { cost: 0, costSource: "auto" },
        reopen: { reason: "تسعير جلسات علاج طبيعي" },
      }))!;
      if (params.totalCost > 0) {
        await tx.insert(costEntries).values({
          patientId, branchId: params.branchId ?? existing.branchId, amount: params.totalCost,
          source: "physio_pricing", //  بأعدادها المدفوعة — فيُعرف آخرُ تجديدٍ من القيد نفسِه (§4.hs التكملة ٦).
          notes: `الكلفة والجلسات: ${describePhysioPlan(params.entries.filter((e) => e.giftLine !== true)) || params.treatmentType}`,
          caseId: physioCase.id,
        });
      }
      await tx.update(patientCases)
        .set({ cost: (physioCase.cost || 0) + params.totalCost, updatedAt: new Date() })
        .where(eq(patientCases.id, physioCase.id));
      //  ══ **والهديةُ صفٌّ يُعرف** (§4.ht — «منها مهداة») ══════════════════════════════════════════════════════════════
      //  الخطّةُ أعلاه تجمع المدفوعَ والمهدى في سطرٍ واحد فلا يُعرف بعدها أيُّها هدية — فيقدّر الاسترجاعُ الهديةَ بالمال وحده.
      //  فكلُّ سطرٍ مُهدى يُكتب أيضاً صفَّ دفعةٍ بلا مبلغ موسوماً `is_free_sessions` **و`plan_credited`** (جلساتُه في الخطّة الآن
      //  فلا تُضاف ثانية، وحذفُه أو تصحيحُه يُنقصها بـ`reconcileGiftPlanTx`) — كهدية «إضافة دفعة» و«خدمة جديدة» بحرفها.
      for (const e of params.entries) {
        //  **سطرُ «منها مهداة» وحده** — التبرّعُ بالخدمة كلِّها (خصمٌ «مجاني») سجلُّه طلبُ الخصم ولا صفَّ دفعةٍ له كما كان.
        if (e.giftLine !== true || !physioSessionsEnterPlan(e.treatmentType, e.sessionCount)) continue;
        await this.createPayment({
          patientId, branchId: params.branchId ?? existing.branchId, caseId: physioCase.id,
          amount: 0, isFreeSessions: true, planCredited: true,
          paymentTreatmentType: e.treatmentType, sessionCount: e.sessionCount,
          notes: `الكلفة والجلسات - ${e.treatmentType} (${e.sessionCount} جلسة هدية)`,
        } as any, tx);
      }
      return updated;
    };
    return params.tx ? await body(params.tx) : await db.transaction(body);
  }

  /**
   * **الجلسةُ المُهداة ترفع خطّةَ صاحب الخطة — بقفلٍ وبدلتا** (٢٠٢٦-٠٩-٢١).
   *
   * عدّادُ الجلسات يقرأ `physio_plan` **وحدها** متى وُجدت ولا يجمعها مع
   * الدفعات أبداً. فهديّةٌ تُكتب في صفّ دفعةٍ فقط تختفي عن صاحب الخطة —
   * وهذه الدالّةُ هي **البابُ الوحيد** الذي يُبقي الاثنين متّسقين، يناديه
   * إنشاءُ الدفعة وتعديلُها وحذفُها بالدلتا نفسِها.
   *
   * ══ ولماذا دلتا لا كتابةٌ كاملة ═══════════════════════════════════════
   * تصحيحُ هديّةٍ من ستٍّ إلى ثلاث، أو حذفُها، يجب أن يُنقص الخطةَ بالمقدار
   * عينه — وإلّا بقيت الستُّ محسوبةً في العدّاد إلى الأبد.
   *
   * ══ والقفلُ شرطُ صحّةٍ لا تحسين ═══════════════════════════════════════
   * قراءةُ الخطة وتعديلُها وكتابتُها ثلاثُ خطوات على عمود jsonb واحد. فمنحان
   * متزامنان لنفس المريض كانا يقرآن الخطةَ عينها ويكتب الأخيرُ فوق الأوّل،
   * **فتضيع هديّةٌ صحيحة**. والقفلُ على صفّ المريض يُسلسلهما.
   *
   * **ولا تُنشئ خطةً لمن لا خطةَ له** (حادثةُ ذي قار ٢٠٢٦-٠٧-٢٩): مريضُ
   * المفرد تاريخُه كلُّه على دفعاته، وعدّادُه يقرؤها فيرى الهديّةَ بلا خطة.
   * **وأنواعُ العلاج الطبيعي وحدها** — دفعةُ طرفٍ أو مسندٍ ليست جلسة.
   * **ولا دينارَ يتحرّك هنا**: لا كلفةَ ولا قيدَ دفتر ولا دفعة.
   */
  async adjustPhysioPlanForGift(
    patientId: number,
    deltas: { treatmentType: string; delta: number }[],
    tx?: DbTransactionLike,
  ): Promise<void> {
    //  **والمفتاحُ يُحَلّ بقاعدة البذرة نفسِها**: صفٌّ بلا نوعٍ مسجَّل يعيش
    //  في دلو «غير محدد»، فطرحٌ يقيس بالنوع الخام لا يجده. و«استشارة طبية»
    //  لا مفتاحَ لها أصلاً، فلا تُزاد ولا تُنقَص.
    const wanted = (deltas ?? [])
      .map((d) => ({ key: physioPlanKeyForPayment(d?.treatmentType, 1), delta: Math.trunc(Number(d?.delta) || 0) }))
      .filter((d): d is { key: string; delta: number } => d.key !== null && d.delta !== 0);
    if (wanted.length === 0) return;

    const body = async (t: any) => {
      //  القفلُ أوّلاً، ثمّ القراءة — فالخطةُ التي نعدّلها هي التي نكتب فوقها.
      const [row] = await t
        .select({ plan: patients.physioPlan, text: patients.treatmentType })
        .from(patients).where(eq(patients.id, patientId)).for("update");
      if (!row) return;
      const current = Array.isArray(row.plan) ? (row.plan as PhysioPlanEntry[]) : null;
      //  بلا خطةٍ قائمة ⟶ لا شيء. عدّادُه يقرأ الدفعات، والهديّةُ فيها.
      if (!current || current.length === 0) return;

      const byType: Record<string, number> = {};
      for (const e of current) {
        const type = String(e?.treatmentType ?? "").trim();
        if (type) byType[type] = (byType[type] ?? 0) + Math.max(0, Math.floor(Number(e?.sessionCount) || 0));
      }
      for (const d of wanted) byType[d.key] = Math.max(0, (byType[d.key] ?? 0) + d.delta);
      const next: PhysioPlanEntry[] = Object.keys(byType)
        .filter((t2) => byType[t2] > 0)
        .map((t2) => ({ treatmentType: t2, sessionCount: byType[t2] }));

      await t.update(patients)
        .set({ physioPlan: next as any, treatmentType: describePhysioPlan(next) || row.text })
        .where(eq(patients.id, patientId));
    };
    return tx ? await body(tx) : await db.transaction(body);
  }

  /**
   * **قيدُ الهديّة في الخطة — ويُوسَم الصفُّ بأنه قُيِّد** (ترحيل ٠٨٧).
   *
   * يُنادى **داخل معاملة إدراج الدفعة** فيقعان معاً أو لا يقع شيء: صفٌّ
   * مُهدىً بلا قيدٍ في الخطة يترك عدّادَ صاحب الخطة ساكناً، وإعادةُ المحاولة
   * تُنتج هديّةً ثانية.
   *
   * **والوسمُ هو ما يسمح بالطرح لاحقاً**: `true` قُيِّد · `false` مُنح ولم
   * يُقيَّد (مريضُ المفرد بلا خطة — وعدّادُه يقرأ الدفعات فيرى الهديّة) ·
   * و`null` صفٌّ سابقٌ للترحيل لا يُطرَح منه شيء أبداً.
   */
  /**
   * **قفلُ صفّ المريض قبل إدراج هديّةٍ بجلسات** (تصحيحُ مراجعةٍ لاحقة).
   *
   * إدراجُ صفّ الدفعة يأخذ `FOR KEY SHARE` على صفّ المريض بحكم مفتاحه
   * الأجنبيّ — **وهو متوافقٌ مع نفسِه**. فهديّتان متزامنتان تُدرِجان معاً،
   * ثمّ تطلب كلٌّ منهما ترقيةَ قفلِها إلى `FOR UPDATE` في
   * `creditGiftToPlanTx` فتنتظر الأخرى ⟶ **جمودٌ حقيقيّ** (`deadlock
   * detected`) تقتل فيه Postgres إحداهما، لا تسلسلٌ نظيف.
   *
   * فالتصعيدُ يقع **قبل** الإدراج: الأولى تمسك `FOR UPDATE` فتنتظرها
   * الثانية قبل أن تُدرج شيئاً، ثمّ تمضي. **وترتيبُ القفل واحد** في
   * المسارين، ولا حلقةَ انتظارٍ ممكنة.
   *
   * **ولا يُقفَل إلّا ما سيُقيَّد**: الشرطُ هو شرطُ `creditGiftToPlanTx`
   * بحرفه — فدفعةٌ عادية لا تُسلسَل بلا سبب، وطرفٌ أو مسندٌ لا يُعَدّ جلسة.
   */
  /**
   * **ترتيبُ قفلٍ واحد لا اثنان: صفُّ المريض ثمّ صفُّ الدفعة** (تصحيحُ
   * مراجعةٍ لاحقة).
   *
   * بذرةُ `pricePhysiotherapy` تقفل صفَّ المريض ثمّ تكتب على صفوف دفعاته
   * (وسمُ ما استوردته)، بينما مسارا التعديل والحذف كانا يقفلان **صفَّ
   * الدفعة أوّلاً** ثمّ يطلبان صفَّ المريض من `adjustPhysioPlanForGift` —
   * فتسعيرٌ يزامن تصحيحاً ⟶ **جمودٌ حقيقيّ** تقتل فيه Postgres إحداهما،
   * فيُردّ تسعيرٌ أو تصحيحٌ مشروع.
   *
   * فصار صفُّ المريض هو الخارجيَّ في المسارين معاً — وهو الترتيبُ نفسُه
   * الذي أرساه `lockPatientForGiftTx` على مسار الإدراج.
   *
   * ولا يُقفَل شيءٌ لدفعةٍ لا وجودَ لها: الاستعلامُ الفرعيُّ يعيد `NULL`
   * فلا صفَّ يُطابق، ويتولّى قفلُ الدفعة بعده أن يقول إنها غير موجودة.
   *
   * ══ **والقفلُ الإرشاديُّ أوّلَ الثلاثة** (مراجعةُ Codex التاسعة) ═══════
   * إعادةُ وسمِ نوع العلاج تنادي `reattachPaymentCase` ⟶ `syncPatientCases`،
   * **وتلك تأخذ `pg_advisory_xact_lock(919, patientId)` أوّلاً ثمّ تكتب على
   * صفوف دفعات المريض**. فمعاملتُنا كانت تمسك صفَّ الدفعة ثمّ تطلب
   * الإرشاديّ، ومزامنةٌ أخرى تمسك الإرشاديَّ ثمّ تطلب صفَّ الدفعة —
   * **جمودٌ حقيقيّ** (`deadlock detected`) تقتل فيه Postgres إحداهما.
   *
   * فالترتيبُ صار واحداً في المسارات كلِّها: **إرشاديّ ⟶ صفُّ المريض ⟶
   * صفُّ الدفعة** — وهو ترتيبُ `syncPatientCases` و`executeNewService`
   * نفسُه. والإرشاديُّ خاصٌّ بالمعاملة ويُعاد أخذُه فيها بلا أثر، فلا يضرّ
   * مُنادياً يملكه سلفاً.
   *
   * **ورقمُ المريض يُقرأ مرّةً واحدة** ويُقفَل به الاثنان معاً — فلا يقع
   * إرشاديٌّ على مريضٍ وصفٌّ على آخر.
   */
  async lockPatientForPaymentWriteTx(tx: any, paymentId: number): Promise<void> {
    const res: any = await tx.execute(sql`
      SELECT patient_id FROM payments WHERE id = ${paymentId}`);
    const patientId = Number((res?.rows ?? res ?? [])[0]?.patient_id);
    if (!Number.isInteger(patientId) || patientId <= 0) return;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(919, ${patientId})`);
    await tx.execute(sql`SELECT id FROM patients WHERE id = ${patientId} FOR UPDATE`);
  }

  /**
   * **وخطةٌ كتبها الموظّفُ بيده ليست مُشتقّةً من دفعةٍ بعد اليوم** (تصحيحُ
   * مراجعةٍ لاحقة).
   *
   * `PUT /api/patients/:id/physio-plan` **يستبدل** الخطةَ بما يكتبه الموظّف
   * — وهي عندئذٍ رقمٌ مؤلَّف لا حاصلُ جمع دفعات. وإبقاءُ وسم `plan_credited`
   * على صفوفه كان يجعل تصحيحاً لاحقاً يطرح من رقمٍ لم يُبنَ منه: خطةُ ستَّ
   * عشرةَ تُستبدَل بعشر، ثمّ تُحذف هديّةُ ستٍّ ⟶ **أربع**، فيُهدَم تصحيحُ
   * الموظّف بلا أن يعلم.
   *
   * فتُرفَع الأوسمةُ القائمة: الرقمُ المؤلَّف هو الحقيقة، ولا تحرّكه
   * تصحيحاتُ الدفعات بعده. **و`NULL` تبقى `NULL`** (صفٌّ سابقٌ للترحيل، لا
   * نَدَّعي أننا سألناه)، **وهديّةٌ جديدة تُقيَّد وتُوسَم كالمعتاد** — هي
   * دخلت الخطةَ القائمة فعلاً.
   */
  async clearPhysioPlanProvenanceTx(tx: any, patientId: number): Promise<void> {
    await tx.execute(sql`SELECT id FROM patients WHERE id = ${patientId} FOR UPDATE`);
    await tx.update(payments).set({ planCredited: false }).where(and(
      eq(payments.patientId, patientId),
      eq(payments.planCredited, true),
    ));
  }

  /**
   * **ودمجُ ملفَّين: خطّتان مؤلَّفتان تُجمعان، وإلّا رُفع الوسم** (مراجعةُ
   * Codex الثانية عشرة).
   *
   * `plan_credited = true` معناه «جلساتُ هذا الصفّ في الخطة **الآن**».
   * والدمجُ ينقل صفوفَ الدفعات إلى الهدف **ويُسقط خطةَ المصدر مع صفّه** —
   * فكان الوسمُ يبقى يشير إلى خطةٍ لم تعد موجودة، ويُقاس على خطةِ الهدف
   * التي لم تُبنَ منه قطّ: خطةُ هدفٍ ١٠ + مصدرٌ فيه هديّةُ ستٍّ مقيَّدة ⟶
   * حذفُ الهديّة بعد الدمج يُنزلها إلى **٤**. مُعادٌ إنتاجُه حيّاً.
   *
   * ══ **والخطّتان تُجمعان حين يملك الطرفان واحدة** ═══════════════════════
   * كلتاهما **رقمٌ مؤلَّف** كتبه موظّف، والمريضُ واحدٌ اشترى في الملفّين
   * معاً — تماماً كما يجمع الدمجُ `total_cost` والدفعاتِ والزياراتِ وقيودَ
   * الكلف. وحينها يبقى وسمُ الصفّ المنقول **صادقاً**: جلساتُه انتقلت مع
   * خطتها إلى خطة الهدف.
   *
   * ══ **ولا تُخترَع خطةٌ لمن لا خطةَ له** (حادثةُ ذي قار) ═════════════════
   * هدفٌ بلا خطة عدّادُه يقرأ دفعاتِه، وإنشاءُ خطةٍ له من خطة المصدر يقلبه
   * إلى القراءة من الخطة وحدها **فتختفي جلساتُ دفعاته هو**. والحارسُ قائمٌ
   * في `adjustPhysioPlanForGift` نفسِها (تنصرف حين لا خطةَ للهدف)، فنُنادي
   * الكاتبَ القانونيَّ ولا نكتب فرعاً ثانياً — **وعندئذٍ يُرفَع الوسمُ عن
   * الصفوف المنقولة** لأن لا خطةَ تحمل جلساتِها، فلا يُطرَح منها لاحقاً.
   *
   * **و`NULL` تبقى `NULL`** (صفٌّ سابقٌ للترحيل، لا نَدَّعي أننا سألناه)،
   * **و`false` تبقى `false`**، **وصفوفُ الهدف نفسِه لا تُمَسّ** — الشرطُ
   * على المعرّفات المنقولة بأعيانها.
   *
   * **ولا دينارَ يتحرّك هنا**: لا كلفةَ ولا قيدَ دفتر ولا دفعة.
   */
  async carryPhysioPlanOnMergeTx(
    tx: any, sourceId: number, targetId: number, movedPaymentIds: number[],
  ): Promise<void> {
    //  القراءةُ تحت القفل: الهدفُ أوّلاً ثمّ المصدر — **نفسُ ترتيب الكتابة
    //  في `mergePatients`** (تحديثُ الهدف ثمّ حذفُ المصدر)، فلا ترتيبَ ثانٍ.
    const [tgt] = await tx.select({ plan: patients.physioPlan })
      .from(patients).where(eq(patients.id, targetId)).for("update");
    const [src] = await tx.select({ plan: patients.physioPlan })
      .from(patients).where(eq(patients.id, sourceId)).for("update");
    const targetPlan = Array.isArray(tgt?.plan) ? (tgt!.plan as PhysioPlanEntry[]) : [];
    const sourcePlan = Array.isArray(src?.plan) ? (src!.plan as PhysioPlanEntry[]) : [];

    if (targetPlan.length > 0 && sourcePlan.length > 0) {
      await this.adjustPhysioPlanForGift(targetId, sourcePlan.map((e) => ({
        treatmentType: String(e?.treatmentType ?? ""),
        delta: Math.max(0, Math.floor(Number(e?.sessionCount) || 0)),
      })), tx);
      return;
    }

    if (movedPaymentIds.length === 0) return;
    await tx.update(payments).set({ planCredited: false }).where(and(
      inArray(payments.id, movedPaymentIds),
      eq(payments.planCredited, true),
    ));
  }

  /**
   * **أيدخل هذا البندُ خطةَ الجلسات؟** — البوّابةُ الواحدة التي يقرؤها
   * القفلُ والقيدُ معاً، فلا يقفل أحدُهما ما لا يقيّده الآخر ولا العكس.
   *
   * ويقرؤها **مَن يقرّر القفلَ للدفعة كلِّها قبل أوّل إدراج** أيضاً
   * (`POST /api/payments`) — فلا شرطَ ثالثٌ ينحرف عن الاثنين.
   */
  giftEntersPlan(values: any): boolean {
    if (!values?.isFreeSessions) return false;
    return physioSessionsEnterPlan(values.paymentTreatmentType, values.sessionCount);
  }

  /**
   * قفلُ المريض **بالترتيب الواحد**: إرشاديّ ⟶ صفُّ المريض — راجع
   * `lockPatientForPaymentWriteTx`.
   *
   * ══ **ويُؤخَذ قبل أوّل إدراجٍ في المعاملة، لا عند أوّل هديّة** ══════════
   * (مراجعةُ Codex العاشرة) إدراجُ صفّ دفعةٍ يأخذ `FOR KEY SHARE` على صفّ
   * المريض بحكم مفتاحه الأجنبيّ — **وهي متوافقةٌ مع نفسِها**. فدفعةٌ
   * مختلطة (بندٌ مدفوعٌ ثمّ هديّة) تُدرج المدفوعَ أوّلاً ثمّ تطلب هنا
   * ترقيةَ القفل إلى `FOR UPDATE`: طلبان متزامنان بالشكل نفسِه يمسكان
   * `KEY SHARE` معاً ثمّ ينتظر كلٌّ ترقيةَ الآخر ⟶ **`deadlock detected`
   * حقيقيّ** (`40P01`) يُردّ به طلبٌ مشروع.
   *
   * فالمُنادي يسأل `giftEntersPlan` عن **بنود الدفعة كلِّها** ويقفل مرّةً
   * واحدة قبل أن يُدرج شيئاً. وإعادةُ أخذ القفلين في المعاملة نفسِها بعد
   * ذلك لا تفعل شيئاً — الإرشاديُّ معدودٌ و`FOR UPDATE` على صفٍّ مقفولٍ
   * منها لا ينتظر — فيبقى الحارسُ لكلّ بندٍ حزاماً ثانياً بلا كلفة.
   */
  async lockPatientPlanRowTx(tx: any, patientId: number): Promise<void> {
    if (!Number.isInteger(patientId) || patientId <= 0) return;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(919, ${patientId})`);
    await tx.execute(sql`SELECT id FROM patients WHERE id = ${patientId} FOR UPDATE`);
  }

  async lockPatientForGiftTx(tx: any, values: any): Promise<void> {
    if (!this.giftEntersPlan(values)) return;
    await this.lockPatientPlanRowTx(tx, Number(values.patientId));
  }

  async creditGiftToPlanTx(tx: any, payment: any): Promise<void> {
    if (!payment?.isFreeSessions) return;
    const n = Math.max(0, Math.floor(Number(payment.sessionCount) || 0));
    const type = String(payment.paymentTreatmentType ?? "").trim();
    //  ══ **وقاعدةُ الخطة هي الحارس، لا العضويةُ في قائمة الأنواع** ═══════
    //  `PHYSIO_TREATMENT_TYPES` تضمّ «استشارة طبية»، فحارسٌ بها كان يقبل
    //  هديّةَ استشارةٍ بجلسات **ويُوسِم صفَّها «قُيِّد»** بينما
    //  `mergePhysioPlan` لا تُدخلها الخطةَ أبداً — وسمٌ يكذب، وطرحٌ لاحق
    //  يُنقص من نوعٍ لا وجود له فيها.
    if (!physioSessionsEnterPlan(type, n)) return;
    //  ══ **والقراءةُ تحت قفل صفّ المريض** ═══════════════════════════════
    //  السؤالُ «أله خطة؟» قرارٌ، وقراءتُه على حالةٍ بائتة تَسِم الصفَّ
    //  `planCredited = false` بينما تسعيرٌ يُنشئ الخطةَ في اللحظة عينها —
    //  فتختفي الهديّةُ عن عدّادٍ صار يقرأ الخطةَ وحدها. وهو **القفلُ نفسُه**
    //  الذي يأخذه `lockPatientForGiftTx` قبل الإدراج، فإعادةُ أخذه داخل
    //  المعاملة عينها لا تفعل شيئاً — والترتيبُ يبقى واحداً في المسارين.
    const [row] = await tx.select({ plan: patients.physioPlan })
      .from(patients).where(eq(patients.id, payment.patientId)).for("update");
    const hasPlan = Array.isArray(row?.plan) && (row!.plan as any[]).length > 0;
    if (hasPlan) await this.adjustPhysioPlanForGift(payment.patientId, [{ treatmentType: type, delta: n }], tx);
    await tx.update(payments).set({ planCredited: hasPlan }).where(eq(payments.id, payment.id));
  }

  /**
   * **والطرحُ لا يقع إلّا على ما قُيِّد فعلاً** — وهذا ما يمنع إفسادَ خطةٍ
   * مشروعة: هديّةٌ سابقةٌ للترحيل لم تدخل الخطةَ قطّ، فحذفُها الآن بطرحٍ
   * أعمى كان يُنزل خطةَ عشرِ جلساتٍ إلى أربع.
   *
   * `before` يجب أن يكون مقروءاً **تحت قفل صفّ الدفعة** في المعاملة نفسِها.
   */
  async reconcileGiftPlanTx(tx: any, before: any, after: any): Promise<void> {
    const giftOf = (p: any) =>
      p && p.isFreeSessions && Number(p.sessionCount) > 0
        ? { type: String(p.paymentTreatmentType ?? ""), n: Number(p.sessionCount) }
        : null;
    //  ══ **وصفٌّ صار هديّةً بعد أن لم يكن هديّةٌ جديدة** ═══════════════════
    //  صفٌّ مدفوع يُصحَّح إلى «مجاني» لا تاريخَ له في الخطة **بحكم التعريف**
    //  (المدفوعُ لا يُقيَّد فيها أبداً)، ووسمُه `null` أو `false` يصف ماضيه
    //  لا حاضره. فكان الشرطُ القديم يقرؤه «غيرَ مقيَّد» فينصرف: الصفُّ يصير
    //  هديّةً والعدّادُ لا يتحرّك.
    //  **فيُعامَل معاملةَ الهديّة الجديدة بالكاتب القانونيّ نفسِه** — يقرأ
    //  الخطةَ تحت القفل، ويقيّد إن وُجدت، ويَسِم الصفَّ بالحقيقة.
    //
    //  **إلّا ما كان في الخطة سلفاً** (`planCredited === true`): صفٌّ مدفوع
    //  استوردته بذرةُ التسعير من سجلّ الدفعات جلساتُه **فيها بالفعل**،
    //  فتقييدُه ثانيةً لأنه صار مجّانياً يعدّها مرّتين. والتغيُّرُ هنا
    //  وصفُ المال لا عددُ الجلسات.
    if (before?.planCredited !== true && !giftOf(before) && giftOf(after)) {
      await this.creditGiftToPlanTx(tx, after);
      return;
    }
    //  ══ **وما هو في الخطة يُقاس بالوسم لا بالمجّانيّة** ════════════════
    //  `planCredited === true` معناه **«جلساتُ هذا الصفّ في الخطة الآن»** —
    //  مُهدىً كان أم مدفوعاً استوردته بذرةُ التسعير. فقياسُ مساهمته
    //  بـ`giftOf` كان يقرأ المدفوعَ المستورَد «صفراً» ويقرأ حالتَه بعد
    //  التصحيح جلستين ⟹ **فيضيفهما وهما فيها أصلاً**.
    const inPlanOf = (p: any) =>
      p && Number(p.sessionCount) > 0
        ? { type: String(p.paymentTreatmentType ?? ""), n: Number(p.sessionCount) }
        : null;
    const credited = before?.planCredited === true;
    const b = credited ? inPlanOf(before) : null;
    const after0 = credited ? inPlanOf(after) : null;
    //  ══ **ولا يُدخَل الخطةَ مفتاحٌ ليس من العلاج الطبيعي** (مراجعةُ Codex
    //  التاسعة) ═══════════════════════════════════════════════════════════
    //  نافذةُ تعديل الدفعة تعرض «أطراف صناعية» و«مساند طبية» صراحةً، وإعادةُ
    //  الوسم إليهما تنقل الدفعةَ إلى حالة الجهاز. وكانت الإضافةُ تمضي بلا
    //  فحص، فتبقى الجلساتُ في `physio_plan` **تحت اسم الجهاز** — عدّادُ
    //  علاجٍ طبيعيّ يحمل مفتاحاً لا يخصّه.
    //
    //  **فالإضافةُ تُفحَص كما تُفحَص الهديّةُ الجديدة** (`physioSessionsEnterPlan`
    //  نفسُها)، **والطرحُ يبقى بالمفتاح الذي قُيِّد به فعلاً** — وإلّا بقيت
    //  بقيّةٌ في الخطة لا يطرحها أحد.
    //
    //  **والمفتاحُ الذي لم يتغيّر يُعدَّل في مكانه**: صفٌّ استوردته بذرةُ
    //  التسعير بوسمٍ غريب موجودٌ في الخطة فعلاً، وتعديلُ عدده وحده ليس
    //  إدخالاً لمفتاحٍ جديد — وطرحُه كان يمحو تاريخاً بتعديلٍ لا علاقةَ له به.
    const sameKey = Boolean(b && after0
      && physioPlanKeyForPayment(b.type, 1) === physioPlanKeyForPayment(after0.type, 1));
    const a = after0 && (sameKey || physioSessionsEnterPlan(after0.type, after0.n)) ? after0 : null;
    if (!b && !a) {
      //  صفٌّ غيرُ مقيَّد: لا يُطرَح منه ولا يُضاف إليه — يبقى كما هو.
      return;
    }
    const patientId = Number(after?.patientId ?? before?.patientId);
    if (!Number.isInteger(patientId) || patientId <= 0) return;
    //  ══ **والهديةُ التي ألغاها استرجاعٌ خرجت من الخطّة يومَها** (§4.ht — المراجعةُ المستقلّة) ══════════════════════════════
    //  الاسترجاعُ المعتمَد يطرح المُهدى الملغى (`giftCut`) من الخطّة ولا يمسّ صفَّ الهدية. فحذفُ ذلك الصفّ بعده (أو إنقاصُه) كان يطرح
    //  جلساته **ثانيةً** فيذهب بجلساتٍ مدفوعة: ١٤ منها ٤ ⟵ إرجاعُ ٤ يُلغي الأربع (٦) ⟵ حذفُ صفّ الهدية ⟵ ٢. فالطرحُ يُقاس بما بقي
    //  من الهدايا **غيرَ ملغاة** لهذا النوع في القسم: ما في الخطّة منها = مجموعُ صفوف الهدية المقيَّدة − الملغى، قبل التعديل وبعده.
    const giftKey = credited && giftOf(before) && b ? physioPlanKeyForPayment(b.type, 1) : null;
    const caseOf = Number(before?.caseId);
    let giftDelta: ((bN: number, aN: number) => number) | null = null;
    if (giftKey && Number.isInteger(caseOf) && caseOf > 0) {
      //  **بترتيب الزمن** (مراجعةُ Codex على #839): كلُّ إلغاءٍ يأكل من الهدايا القائمة يومَ استرجاعه وحدها، الأحدثَ أوّلاً — لا من هديةٍ
      //  مُنحت بعده (إلغاءُ هديةٍ مقدَّرةٍ بلا صفٍّ قديماً كان يمنع طرحَ هديةٍ جديدة إذا حُذفت).
      const gifts = (await tx.execute(sql`
        SELECT id, payment_treatment_type t, session_count n, date FROM payments
         WHERE case_id = ${caseOf} AND is_free_sessions = true AND plan_credited = true AND id <> ${Number(before.id) || 0}`)).rows as any[];
      const cuts = (await tx.execute(sql`
        SELECT r.sessions_returned, COALESCE(p.date, r.decided_at) AS at, COALESCE(p.id, 0) AS pid FROM patient_refund_requests r
          LEFT JOIN payments p ON p.id = r.payment_id
         WHERE r.case_id = ${caseOf} AND r.status = 'approved' AND r.sessions_returned IS NOT NULL`)).rows as any[];
      type Ev = { at: number; ord: number; n: number; cut: boolean };
      const tOf = (d: unknown) => (d ? new Date(d as any).getTime() : 0);
      const others: Ev[] = gifts.filter((r) => physioPlanKeyForPayment(String(r.t ?? ""), 1) === giftKey)
        .map((r) => ({ at: tOf(r.date), ord: Number(r.id), n: Math.max(0, Number(r.n) || 0), cut: false }));
      const cutEvs: Ev[] = cuts.map((r) => ({
        at: tOf(r.at), ord: Number(r.pid) || Number.MAX_SAFE_INTEGER, cut: true,
        n: (Array.isArray(r.sessions_returned) ? r.sessions_returned : [])
          .filter((e: any) => physioPlanKeyForPayment(String(e?.treatmentType ?? ""), 1) === giftKey)
          .reduce((x: number, e: any) => x + Math.max(0, Math.floor(Number(e?.giftCut) || 0)), 0),
      })).filter((e) => e.n > 0);
      //  **ما بقي من الهدايا كلِّها في الخطّة** إذا كان هذا الصفُّ بتاريخٍ وعدد: كلُّ إلغاءٍ يأكل ممّا قبله الأحدثَ أوّلاً. والفرقُ بين
      //  حالَي الصفّ (قبل التعديل وبعده — العددُ **والتاريخ**، مراجعةُ Codex على #841) هو ما يتحرّك في الخطّة.
      const liveTotal = (rowAt: number, rowN: number) => {
        const ev = [...others, ...(rowN > 0 ? [{ at: rowAt, ord: Number(before?.id) || 0, n: rowN, cut: false }] : []), ...cutEvs]
          .sort((x, y) => x.at - y.at || x.ord - y.ord);
        const live: number[] = [];
        for (const e of ev) {
          if (!e.cut) { live.push(e.n); continue; }
          let k = e.n;
          for (let i = live.length - 1; i >= 0 && k > 0; i--) { const t = Math.min(k, live[i]); live[i] -= t; k -= t; }
        }
        return live.reduce((x, y) => x + y, 0);
      };
      if (cutEvs.length > 0) {
        const bAt = tOf(before?.date);
        const aAt = after?.date ? tOf(after.date) : bAt;
        giftDelta = (bN, aN) => liveTotal(aAt, aN) - liveTotal(bAt, bN);
      }
    }
    const deltas = b && a && sameKey
      ? [{ treatmentType: b.type, delta: giftDelta ? giftDelta(b.n, a.n) : a.n - b.n }]
      : [
        ...(b ? [{ treatmentType: b.type, delta: giftDelta ? giftDelta(b.n, 0) : -b.n }] : []),
        ...(a ? [{ treatmentType: a.type, delta: a.n }] : []),
      ];
    await this.adjustPhysioPlanForGift(patientId, deltas, tx);
    //  صارت الهديّةُ صفراً أو غيرَ مجّانية ⟹ لم يعد لها رصيدٌ في الخطة.
    if (after && !a) await tx.update(payments).set({ planCredited: false }).where(eq(payments.id, after.id));
  }

  // Add a service's price onto the case it belongs to (resolved from its
  // treatment tag), keeping sum(case costs) in step with the total_cost bump
  // the caller makes. Device cases become 'manual' (an explicitly priced
  // sale); the physio case keeps its costSource so the floor's holder logic
  // still works. Never touches patients.total_cost itself.
  async addToCaseCost(patientId: number, opts: { tag?: string | null; treatmentType?: string | null }, amount: number): Promise<void> {
    if (!(amount > 0)) return;
    let caseId = await this.resolveCaseId(patientId, opts);
    if (!caseId) {
      await this.syncPatientCases(patientId);
      caseId = await this.resolveCaseId(patientId, opts);
    }
    if (!caseId) return;
    const [c] = await db.select().from(patientCases).where(eq(patientCases.id, caseId));
    if (!c) return;
    const isDevice = c.caseType === "prosthetic" || c.caseType === "medical_support";
    await db.update(patientCases)
      .set({ cost: (c.cost || 0) + amount, ...(isDevice ? { costSource: "manual" } : {}), updatedAt: new Date() })
      .where(eq(patientCases.id, caseId));
  }

  // Which case a new payment/visit settles, from its treatment tag / type.
  // Mirrors the migration's linking so new rows attribute consistently.
  async resolveCaseId(patientId: number, opts: { tag?: string | null; treatmentType?: string | null }, tx?: any): Promise<number | null> {
    const cases: PatientCase[] = await (tx ?? db).select().from(patientCases).where(eq(patientCases.patientId, patientId));
    // Containment (not equality): compound tags like "روبوت، أطراف صناعية"
    // must still resolve to the device case. **The rule lives in
    // `shared/payment_case.ts` (`resolveCaseIdFrom`)** so the adoption of
    // case-less rows when a case opens later reads the very same rule (§4.hh).
    return resolveCaseIdFrom(cases, opts);
  }

  /**
   * **المريضُ الفعّال وحده** (ترحيل ٠٦٨) — نقطةُ الخنق التي تُخرج الملفَّ
   * المحذوفَ من كلّ مسارٍ تشغيليّ دفعةً واحدة.
   *
   * إحدى وثلاثون نقطةً تنادي هذه الدالّة قبل أن تقرأ أو تكتب: الزيارةُ
   * والدفعةُ والمعاينةُ وأمرُ التصنيع والوثيقةُ والخدمةُ الجديدة. فتصفيةُ
   * الشرط هنا تكفي، **ولا يُترَك لكلّ نقطةٍ أن تتذكّره بنفسها**.
   *
   * ومَن أراد الصفَّ **مهما كانت حالته** — السلّةُ والاستعادةُ والحذفُ
   * النهائيّ ولقطةُ التدقيق — ينادي `getPatientAnyState` صراحةً. فالاستثناءُ
   * يُطلَب باسمه ولا يُنال بالسهو.
   */
  async getPatient(id: number, tx?: any): Promise<Patient | undefined> {
    const [patient] = await (tx ?? db).select().from(patients)
      .where(and(eq(patients.id, id), activePatientDrizzle()));
    return patient;
  }

  /** الصفُّ كما هو — محذوفاً كان أو فعّالاً. **لمسارِ السلّة وحده.** */
  async getPatientAnyState(id: number, tx?: any): Promise<Patient | undefined> {
    const [patient] = await (tx ?? db).select().from(patients).where(eq(patients.id, id));
    return patient;
  }

  /**
   * `opts.onPhase` — **تشخيصٌ مؤقّت وحده** (٢٠٢٦-٠٩-١٧، راجع
   * `server/diagnostics/request_timing.ts`).
   *
   * اختياريٌّ تماماً: كلُّ مُستدعٍ آخر ينادي الدالّةَ بمعامِلٍ واحد كما كان
   * **فلا يُسجَّل حرف**. ولا يغيّر شيئاً حين يحضر أيضاً — نداءٌ متزامنٌ
   * إنليّ بين سطرين، **بلا منطقٍ تجاريّ يتبدّل، ولا مهلةٍ تُعدَّل، ولا
   * خطوةٍ تُنقَل إلى الخلفية، ولا ترتيبٍ يتغيّر**.
   */
  async createPatient(
    insertPatient: InsertPatient,
    //  `sharedPhone` (§4.ef): تأكيدُ الاستقبال أنّ الرقمَ رقمُ قريبٍ له ملفّ — يُقبل تحت قفل الرقم إن كان ذاك الملفُّ يحمله فعلاً.
    opts?: { onPhase?: (phase: string) => void; sharedPhone?: SharedPhoneConfirm | null },
  ): Promise<Patient> {
    const { registrationDate, ...patientData } = insertPatient as InsertPatient & { registrationDate?: string | null };

    const valuesToInsert: any = { ...patientData };

    // ══ الهوية العلنية تولد في القاعدة، لا في الطلب (ترحيل ٠٥٢) ═══════
    // يُحذف الحقل دائماً — فيسري افتراضُ العمود
    // (nextval على التسلسل المخصَّص) ذرّياً. وهو ما يجعل إدراجين متزامنين
    // لا يمكن أن يلتقيا على رمز، ويجعل قيمةً ملفَّقة في جسم الطلب بلا أثر
    // حتى لو تجاوزت عقدَ zod. نفس نمط الأعمدة المشتقّة من الهاتف تحته.
    delete valuesToInsert.patientCode;
    //  والرقمُ المشترك (§4.ef) لا يُكتب من الجسم — يضعه فحصُ الرقم أدناه وحده.
    delete valuesToInsert.phoneSharedWithPatientId;
    delete valuesToInsert.phoneSharedRelation;

    // ══ صدقُ التسجيل (تصحيحٌ معماريّ) — التسجيلُ بلا كلفةٍ دائماً ═══════
    // نفسُ نمط `patientCode` أعلاه بالضبط: قيمةٌ يرسلها المنادي — حاضراً
    // أو مستقبلياً، عبر النقطة أو مباشرةً — لا تصل القاعدة أبداً. المريضُ
    // الجديد يُفتح **دائماً** بكلفةِ صفر؛ التسعيرُ من مسار الخدمة المخصَّص
    // لاحقاً لا من هنا.
    valuesToInsert.totalCost = 0;

    // نقطة الخنق الوحيدة لتطبيع رقم الاتصال عند الإنشاء. الأعمدة الثلاثة
    // المشتقّة تُكتب من الدالّة دائماً — فقيمة يرسلها العميل لأيٍّ منها
    // تُستبدَل هنا ولا تصل القاعدة. `phone` يُحفظ كما كُتب بعد قصّ الأطراف.
    {
      const n = normalizePhone(valuesToInsert.phone, valuesToInsert.phoneCountry || DEFAULT_PHONE_COUNTRY);
      valuesToInsert.phone = n.raw || null;
      valuesToInsert.phoneE164 = n.e164;
      valuesToInsert.phoneCountry = n.country;
      valuesToInsert.phoneStatus = n.status;
    }

    if (registrationDate) {
      const baghdadOffset = 3 * 60 * 60 * 1000;
      const nowBaghdad = new Date(Date.now() + baghdadOffset);
      const todayBaghdad = nowBaghdad.toISOString().split('T')[0];
      
      if (registrationDate === todayBaghdad) {
        // Today's date: let defaultNow() set the actual current timestamp
      } else {
        // Backdated: use the selected date with current Baghdad time
        const currentHours = nowBaghdad.getUTCHours();
        const currentMinutes = nowBaghdad.getUTCMinutes();
        const currentSeconds = nowBaghdad.getUTCSeconds();
        
        const [year, month, day] = registrationDate.split('-').map(Number);
        const backdatedBaghdad = new Date(Date.UTC(year, month - 1, day, currentHours, currentMinutes, currentSeconds));
        // Convert Baghdad time back to UTC for storage
        valuesToInsert.createdAt = new Date(backdatedBaghdad.getTime() - baghdadOffset);
      }
    }
    
    // ══ **حفظُ المريض = واتساب جاهزة — في معاملةٍ واحدة** ══════════════
    //
    //  ══ عطلان لا عطلٌ واحد ═════════════════════════════════════════════
    //  **(أ) عطلُ المزوّد** — Meta ساقطة، أو الشبكةُ مقطوعة، أو التوكن، أو
    //      قالبٌ لم يُعتمَد. هذه **لا تبلغ هنا إطلاقاً**: لا نداءَ شبكةٍ
    //      داخل هذه المعاملة، والإرسالُ كلُّه بعد `COMMIT` في العامل. فلا
    //      يمكن لعطلٍ عند Meta أن يتراجع عن تسجيلِ مريض.
    //
    //  **(ب) عطلُ القاعدة نفسِها** — تعذّرُ حفظِ الحالة الدائمة. وهذا
    //      **ليس عطلَ واتساب**، وابتلاعُه كان يُنتج أسوأَ حالةٍ ممكنة:
    //      ردٌّ ٢٠١ بمريضٍ رايتُه مرفوعة، **بلا جهةٍ وبلا ترحيب** — ووعدٌ
    //      ضاع بلا أن يعلم أحد، ولا سبيلَ لاكتشافه لاحقاً.
    //
    //  فالثلاثةُ معاً أو لا شيء: صفُّ المريض · جهةُ الاتصال · صفُّ الترحيب.
    //  وفشلُ المعاملة يُصعِّد فيردّ الطلبُ خطأً — وهو الصواب: الكتابةُ في
    //  القاعدة فشلت فعلاً، ولا يجوز أن نقول «تمّ».
    //
    //  ولا شيءَ يقع للمرضى القدامى: الرايةُ افتراضُها `FALSE` في القاعدة،
    //  ونموذجُ التسجيل الجديد وحده يرسل `true`.
    const patient = await db.transaction(async (tx) => {
      // ══ منعُ تكرار التسجيل — الاسمُ بادئةً، والهاتفُ مطابقةً تامّة ══════
      //  **داخل هذه المعاملة قبل أيّ `INSERT`**: القفلُ الاستشاريّ يُقفَل
      //  ثمّ الفحصُ يقع، فمحاولتان متزامنتان لنفس الاسم أو الهاتف تتسلسلان
      //  ولا تنجحان معاً. رفضٌ هنا = صفرُ كتابة (لا صفَّ مريض ولا جهةَ
      //  اتصال ولا ترحيب).
      //
      //  **والفحصُ على الفعّالين وحدهم** (قرارُ مالكٍ صريح، ٢٠٢٦-٠٩-١٨):
      //  المريضُ المحذوف خارجَ منعِ التكرار تماماً — اسمُه لا يمنع، ورقمُه
      //  لا يمنع، وملفٌّ جديدٌ مطابقٌ له في كلّ بياناته يُسجَّل بصورةٍ
      //  طبيعية. فلا `checkTrash` هنا إطلاقاً (وهو باقٍ على بابِ التعديل
      //  وحده). الشرحُ الكامل في `patients/duplicate_guard.ts`، القسم ٣.
      await assertNameAvailableForRegistration(tx, valuesToInsert.name);
      if (valuesToInsert.phoneE164) {
        //  **ورقمُ قريبٍ مؤكَّد يمرّ** (§4.ef): «قريب يستعمل الرقم نفسه» في نافذة الاستقبال — والملفُّ المؤكَّد عليه يُحفظ مع صلته.
        const { sharedWithPatientId } = await assertPhoneAvailable(tx, valuesToInsert.phoneE164, null,
          { sharedWithPatientId: opts?.sharedPhone?.withPatientId ?? null });
        if (sharedWithPatientId !== null) {
          valuesToInsert.phoneSharedWithPatientId = sharedWithPatientId;
          valuesToInsert.phoneSharedRelation = opts?.sharedPhone?.relation ?? null;
        }
      }

      const [row] = await tx.insert(patients).values(valuesToInsert).returning();
      if (row.whatsappNotificationsEnabled) {
        await registerWhatsappWelcome(tx as any, {
          patientId: row.id,
          phoneE164: row.phoneE164,
          patientCode: row.patientCode,
          enabled: true,
        });
      }
      return row;
    });

    // Create the case row(s) for this new patient from its flags (Phase 3).
    // `totalCost` is forced to 0 above, so every new case's derived cost
    // (in `syncPatientCases`) starts at zero too — no separate change needed
    // there. And no registration cost_entries writer here anymore: pricing a
    // freshly-registered patient is not a thing this function does — it
    // happens later through the dedicated service path.
    //  ══ تشخيصٌ مؤقّت — الطوران حول `syncPatientCases` وحدها ════════════
    //  السطرُ الوحيد الذي يُشتبَه بتعليقه داخل هذه الدالّة بعد `COMMIT`.
    //  الطوران يحيطان به **ولا يلمسانه**: لا `try` جديد يبتلع خطأً، ولا
    //  مهلةَ تُضاف، ولا نداءَ يُنقَل خارج التسلسل.
    opts?.onPhase?.("before_sync_patient_cases");
    await this.syncPatientCases(patient.id);
    opts?.onPhase?.("after_sync_patient_cases");
    return patient;
  }

  /**
   * `costCaseId` — حالةُ المريض التي تخصّها حركةُ الكلفة (ترحيل ٠٥٦).
   *
   * هذه الدالّة **قناةُ مصادرَ عدّة**: زيارةٌ بكلفة، وخدمةٌ جديدة، وتعديلٌ
   * إداري. فمنها ما يعرف قسمَه يقيناً ومنها ما لا يعرفه — والمنادي وحده
   * يميّز. فيُمرَّر صراحةً ولا يُخمَّن هنا من أعلام المريض: مريضٌ يحمل
   * ثلاثةَ أقسام تجعل كلَّ استنتاجٍ منها كذبةً على قسمين.
   */
  //  `tx` اختيارية — والقيدُ يُكتب داخلها كالتحديث تماماً، فلا تُنقَل الكلفةُ
  //  في معاملةٍ ويُقيَّد تاريخُها خارجها.
  /**
   * `syncSoleCaseCost`: **يكتمل تناسقُ الكلفة في الاتجاه الآخر** (تصحيحٌ
   * لاحقٌ على PR #267، 2026-08-31).
   *
   * ══ العطبُ المتبقّي ═══════════════════════════════════════════════════
   * إصلاحُ القلم (`updateCaseCost` أعلاه) كتب `total_cost` من كلفة الحالة.
   * لكنّ الاتجاه المعاكس — «تعديل مريض» يكتب `totalCost` مباشرةً كقيمةٍ
   * مطلقة (خطوة ٣ أدناه) ثمّ يحسب الفرقَ لاحقاً لقيد الدفتر وحده — **لا
   * يلمس `patient_cases` إطلاقاً**. فبطاقةُ الحالة تبقى على رقمها القديم
   * حتى يعدّلها الموظّف من تبويبها هي بنفسه.
   *
   * ══ لماذا مفتاحٌ اختياريّ لا سلوكٌ دائم ════════════════════════════════
   * هذه الدالّةُ نقطةُ خنقٍ يناديها عدّةُ مسارات (`new_service/store.ts`
   * أبرزُها) **بهويّة حالةٍ محسومةٍ سلفاً** (`costCaseId` صريح) وبمنطق
   * توزيعٍ خاصٍّ بها (`addToCaseCostById` تراكميّاً لكلّ بند). لو زامَنَ هذا
   * التزامنُ الجديد كلَّ نداء لَتعارض مع تلك المسارات. فالمزامنةُ **معزولةٌ
   * خلف علمٍ صريح**، والبابُ الوحيد الذي يرفعه اليوم `PUT /api/patients/:id`
   * («تعديل مريض») — البابُ الذي وُصف العطبُ من جهته فقط.
   *
   * ══ القاعدة — بالكتابة فوق هنا، لا بالجمع ═════════════════════════════
   * خلافاً لبقيّة كتّاب `patient_cases.cost` (تراكميّون عمداً — مصدرُ كلفةٍ
   * جديد يُضاف لا يمحو ما سبقه)، هذا الحقلَ نفسَه في «تعديل مريض» **قيمةٌ
   * مطلقة يكتبها الموظّف** لا دلتا (نفسُ ما يفعله الكودُ القائم بـ`totalCost`
   * أصلاً). فلمريضٍ بحالةٍ واحدةٍ لا غير، الإجماليُّ **هو** كلفةُ تلك الحالة
   * حرفياً — لا مكان آخر يذهب إليه المال. الكتابةُ فوق هنا تضمن اتّفاقهما
   * **حتماً** بعد الحفظ، حتى لو انحرفا سابقاً (عطبٌ تاريخي)؛ دلتا كانت
   * ستُبقي الانحرافَ القديم قائماً بنفس مقداره.
   *
   * ══ التعدّد — لا تخمين ولا كتابةٌ فوق الكلّ ═════════════════════════════
   * أكثرَ من حالةٍ نشطة ⟹ **لا تُمَسّ أيّ حالة**؛ لا مؤشّرَ يقول أيَّ حالةٍ
   * قصدها الموظّف، وكتابةُ الفرق على واحدةٍ عشوائية أو على كلّها معاً كلاهما
   * كذبٌ. تُعاد الحالةُ `"ambiguous"` ليترجمها المنادي إلى رسالةٍ صريحة تقول
   * للموظّف: عدّل كلَّ حالةٍ من تبويبها.
   *
   * صفرُ حالاتٍ نشطة ⟹ لا شيءَ يُسوَّى — ليست غموضاً، بل غياب موضوع.
   */
  async updatePatient(
    id: number, updates: Partial<InsertPatient>, costSource: string = "manual_edit",
    costCaseId: number | null = null, tx?: any, syncSoleCaseCost: boolean = false,
    //  **فرعُ قيد الكلفة** (ترحيل ٠٨٠) — «الفرعُ الذي حدثت فيه الحركة».
    //  غيابُه يُبقي السلوكَ القائم بحرفه: فرعُ تسجيل المريض.
    costBranchId: number | null = null,
    //  تأكيدُ الرقم المشترك (§4.ef) — حين يتغيّر الرقمُ إلى رقمٍ يحمله قريبٌ له ملفّ.
    sharedPhone: SharedPhoneConfirm | null = null,
  ): Promise<(Patient & { caseCostSync?: "synced" | "ambiguous" | null }) | undefined> {
    // ══ تعديلٌ يمسّ وجهةَ واتساب ⟶ **وحدةٌ دائمة واحدة** ═══════════════
    //
    //  الحالةُ التي يجب ألّا تقع أبداً:
    //      `patients.phone` = الرقمُ الجديد
    //      وجهةُ الاتصال النشطة = الرقمُ **القديم**
    //  فتذهب تحديثاتُ جهازه إلى رقمٍ لم يعد له — وقد يكون لغيره الآن.
    //
    //  وكانت ممكنةً فعلاً: التحديثُ يُثبَّت، ثم تُزامَن الجهةُ في معاملةٍ
    //  ثانية، ثم يُبتلَع خطؤها. فيبقى الصفُّ الجديد والجهةُ القديمة معاً.
    //
    //  فحين لا يمرّر المنادي معاملةً ويمسّ التعديلُ الرقمَ أو الراية، تُفتح
    //  معاملةٌ تشمل الاثنين. ومَن مرّر معاملتَه فالوحدةُ وحدتُه أصلاً.
    if (!tx && ((updates as any).phone !== undefined
      || (updates as any).whatsappNotificationsEnabled !== undefined
      //  **ونفسُ السببِ للمزامنة**: كتابةُ `total_cost` وكتابةُ
      //  `patient_cases.cost` يجب أن تنجحا معاً أو تتراجعا معاً.
      || (syncSoleCaseCost && (updates as any).totalCost !== undefined))) {
      return await db.transaction((t) =>
        this.updatePatient(id, updates, costSource, costCaseId, t, syncSoleCaseCost, costBranchId, sharedPhone));
    }
    const h = tx ?? db;
    // The generic patch is one of the ways total_cost moves (management edit,
    // خدمة جديدة, paid visit) — the ledger entry is written here, at the choke
    // point, so no caller can move the number without dating the move.
    const wantsCost = (updates as any).totalCost !== undefined;
    const [before] = wantsCost
      ? await h.select({ totalCost: patients.totalCost, branchId: patients.branchId }).from(patients).where(eq(patients.id, id))
      : [undefined as any];

    // Phone: same choke point as the cost ledger. The three derived columns
    // are NEVER writable by a caller — they are stripped unconditionally and
    // re-derived only when `phone` itself is part of the patch. Without the
    // strip, a body carrying `phoneStatus: "ok"` with no `phone` would mark a
    // garbage number as clean.
    const patch: any = { ...updates };

    // ══ الهوية العلنية لا تُعدَّل — ورفضٌ صريح لا تجاهلٌ صامت ══════════
    // نقلُ رمزٍ بين ملفّين يقلب هويّتين معاً: ورقةُ مريضٍ تدلّ على غيره،
    // ورسالةُ تلغرام تصل غير صاحبها. فالمحاولة تُردّ بنصّها لا تُبتلع —
    // ومَن يعيد إرسال الصفّ كما قرأه (بنفس الرمز) لا يُعطَّل عليه التعديل.
    if (patch.patientCode !== undefined) {
      const [row] = await h.select({ patientCode: patients.patientCode })
        .from(patients).where(eq(patients.id, id));
      if (row && String(patch.patientCode) !== row.patientCode) {
        throw new Error("رمز المريض ثابت ولا يقبل التعديل");
      }
      delete patch.patientCode;
    }

    delete patch.phoneE164;
    delete patch.phoneCountry;
    delete patch.phoneStatus;
    //  والرقمُ المشترك (§4.ef) لا يُكتب من الجسم — يضعه فحصُ الرقم أدناه وحده.
    delete patch.phoneSharedWithPatientId;
    delete patch.phoneSharedRelation;
    if ((updates as any).phone !== undefined) {
      // The stored country is the normalization hint, so re-typing a Turkish
      // number on a Turkish file still resolves as Turkish.
      const [existing] = await h
        .select({ phoneCountry: patients.phoneCountry, phoneE164: patients.phoneE164 })
        .from(patients)
        .where(eq(patients.id, id));
      const hint = (updates as any).phoneCountry || existing?.phoneCountry || DEFAULT_PHONE_COUNTRY;
      const n = normalizePhone((updates as any).phone, hint);
      patch.phone = n.raw || null;
      patch.phoneE164 = n.e164;
      patch.phoneCountry = n.country;
      patch.phoneStatus = n.status;

      // ══ رقمٌ واحد لمريضٍ فعّالٍ واحد — على التعديل أيضاً ═══════════════
      //  «رقمُ المريض نفسِه بلا تغيير يبقى صالحاً»: الفحصُ فقط حين يتغيّر
      //  الرقمُ المطبَّع فعلياً عن المخزَّن على هذا الملفّ بعينه، فتصحيحُ
      //  الصياغة وحده (بلا تغيّر E.164) لا يصطدم بنفسه. `h` هنا مضمونٌ أن
      //  يكون داخل معاملةٍ فعلية (إعادةُ الدخول أعلى الدالّة) — الشرطُ الذي
      //  يحتاجه `pg_advisory_xact_lock` في الحارس.
      //
      //  **و`checkTrash: true`** (تصحيحٌ لاحقٌ ثانٍ، ٢٠٢٦-٠٩-٠٨): بلا هذا
      //  العلم كان مريضٌ فعّالٌ يستطيع الانتقال إلى رقم مريضٍ **محذوفٍ** في
      //  السلّة، فإن استُعيد الأصلُ لاحقاً صار فعّالان بنفس الرقم — يخرق
      //  الحجزَ الذي بُني لأجله القسمُ ٤ في `duplicate_guard.ts` تحديداً.
      //  `excludePatientId: id` يبقى يستثني صفَّ المريض نفسِه من فحص
      //  الفعّالين فقط؛ فحصُ السلّة لا يحتاج استثناءً — صفٌّ فعّالٌ لا يظهر
      //  بين المحذوفين أبداً.
      if (n.e164 && n.e164 !== existing?.phoneE164) {
        //  **والرقمُ الجديد مشتركٌ مؤكَّد أو لا اشتراك** (§4.ef): رقمٌ يحمله قريبٌ أُكّد عليه يُحفظ بصلته، ورقمٌ لا يحمله غيرُه يمحو
        //  اشتراكاً قديماً — فلا يبقى «مشترك مع أحمد» على رقمٍ لم يعد رقمَه.
        const { sharedWithPatientId } = await assertPhoneAvailable(h, n.e164, id,
          { checkTrash: true, sharedWithPatientId: sharedPhone?.withPatientId ?? null });
        patch.phoneSharedWithPatientId = sharedWithPatientId;
        patch.phoneSharedRelation = sharedWithPatientId !== null ? (sharedPhone?.relation ?? null) : null;
      } else if (!n.e164) {
        //  الرقمُ مُسح ⟵ لا اشتراك.
        patch.phoneSharedWithPatientId = null;
        patch.phoneSharedRelation = null;
      }
    }

    // Stripping the derived columns can empty an otherwise-valid patch (a body
    // carrying ONLY `phoneStatus`, for instance). Drizzle throws "No values to
    // set" on an empty .set(), which would surface as a 500 on a request that
    // asks for nothing — so answer it with the current row instead. Found by
    // the live Postgres run, not by types.
    if (Object.keys(patch).length === 0) {
      const [current] = await h.select().from(patients).where(eq(patients.id, id));
      return current;
    }

    const [updated] = await h.update(patients)
      // Cast: drizzle-zod widens the jsonb columns (physioPlan) into a shape
      // Drizzle's own .set() type doesn't accept back. The values are validated
      // by the callers that build them, not by this assignment.
      .set(patch as any)
      .where(eq(patients.id, id))
      .returning();
    let caseCostSync: "synced" | "ambiguous" | null = null;
    let insertedEntryId: number | null = null;
    if (updated && wantsCost && before) {
      const delta = (updated.totalCost || 0) - (before.totalCost || 0);
      if (delta !== 0) {
        const [entryRow] = await h.insert(costEntries).values({
          patientId: id, branchId: costBranchId ?? updated.branchId, amount: delta, source: costSource,
          caseId: costCaseId,
        }).returning({ id: costEntries.id });
        insertedEntryId = entryRow?.id ?? null;

        // ══ إكمالُ الاتساق — بطاقةُ الحالة تتبع الإجماليّ (تصحيحٌ لاحقٌ
        // على PR #267، 2026-08-31) ═══════════════════════════════════════
        // مقفولةٌ خلف `syncSoleCaseCost` — انظر الشرحَ فوق توقيع الدالّة.
        // **الكتابةُ فوق لا الجمع**: `totalCost` هنا قيمةٌ مطلقة كتبها
        // الموظّف، فلمريضٍ بحالةٍ واحدة الإجماليُّ **هو** كلفةُ تلك الحالة
        // — لا مكانَ آخر يذهب إليه المال. والتعدّدُ **لا يُخمَّن**: صفٌّ
        // واحد فقط تُكتب كلفتُه، وأكثرَ من صفٍّ لا تُمَسّ أيُّ حالة.
        if (syncSoleCaseCost) {
          const allCases = await h.select({ id: patientCases.id, cost: patientCases.cost, status: patientCases.status })
            .from(patientCases)
            .where(eq(patientCases.patientId, id));
          const activeCases = allCases.filter((c: any) => c.status === "active");
          if (activeCases.length === 1) {
            //  ══ **وقسمٌ مغلقٌ يحمل كلفةً يبقى له مالُه** (المراجعةُ الشاملة ٢٠٢٦-١٠-٠٢، §4.bo) ══
            //  الإغلاقُ لا يصفّر الكلفة، فكانت الكتابةُ فوق تنقل الإجماليَّ كلَّه — ومعه طرفٌ مسلَّمٌ مغلق — إلى
            //  القسم المفتوح الوحيد، فيتضخّم متبقّيه. فحين يحمل غيرُه كلفةً يُنقل **الفرقُ** وحده، وإلّا بقيت
            //  الكتابةُ فوق كما كانت (تشفي بطاقةً قديمةً لمريضٍ بقسمٍ واحد — §4.bn).
            const othersCost = allCases
              .filter((c: any) => c.id !== activeCases[0].id)
              .reduce((sum: number, c: any) => sum + (Number(c.cost) || 0), 0);
            const delta = (updated.totalCost || 0) - (before?.totalCost || 0);
            const nextCost = othersCost > 0
              ? Math.max(0, (Number(activeCases[0].cost) || 0) + delta)
              : updated.totalCost;
            await h.update(patientCases)
              .set({ cost: nextCost, costSource: "manual", updatedAt: new Date() })
              .where(eq(patientCases.id, activeCases[0].id));
            //  وقيدُ الدفتر يُنسب إلى القسم الذي حمل الفرق — فلا يسقط من إيراد الأقسام (§4.be).
            if (insertedEntryId !== null && costCaseId == null) {
              await h.update(costEntries).set({ caseId: activeCases[0].id }).where(eq(costEntries.id, insertedEntryId));
            }
            caseCostSync = "synced";
          } else if (activeCases.length > 1) {
            caseCostSync = "ambiguous";
          }
          //  صفرُ حالاتٍ: لا شيءَ يُسوَّى، ولا غموضَ — `caseCostSync` يبقى
          //  `null` (غيابُ موضوعٍ لا غيابَ قرار).
        }
      }
    }

    // ══ الرقمُ تغيّر أو الرايةُ تبدّلت ⇒ الجهةُ تتبع ═══════════════════
    //  **نقطةُ الخنق نفسُها**: كلُّ مسارٍ يعدّل مريضاً يمرّ من هنا، فلا موضعَ
    //  يُنسى فتبقى الرسائلُ تذهب إلى رقمٍ قديم.
    //
    //  والقواعدُ الثلاث صريحة:
    //   • أُطفئت الراية ⇒ تُسحَب الجهاتُ النشطة، فلا يُستحقّ لها شيءٌ بعدُ.
    //   • تغيّر الرقم والرايةُ مرفوعة ⇒ القديمةُ تُختَم والجديدةُ تُنشأ،
    //     **وبلا ترحيبٍ ثانٍ**: تعديلُ رقمٍ ليس تسجيلاً جديداً.
    //   • أُعيدت الراية ⇒ جهةٌ من الرقم الحالي، **وبلا بثٍّ رجعيّ**: أحداثُ
    //     الأمس لم تُستحقّ لها صفوفٌ أصلاً — والغيابُ أمتنُ من الترشيح.
    //
    //  **وبالمُشغّل نفسِه `h`، وبلا ابتلاعِ خطأ**: هذه كتابةُ قاعدةٍ لا نداءُ
    //  مزوّد. فشلُها يُصعِّد فتتراجع المعاملةُ كلُّها — الصفُّ والجهةُ معاً —
    //  ويبقى الملفُّ على حالته القديمة **المتّسقة**. وذلك خيرٌ ألفَ مرّة من
    //  رقمٍ جديد مع جهةٍ قديمة نشطة لا يعلم بها أحد.
    if (updated && (patch.phoneE164 !== undefined || patch.whatsappNotificationsEnabled !== undefined)) {
      if (!updated.whatsappNotificationsEnabled) {
        await revokeWhatsappContacts(h as any, id, null);
      } else {
        const contactId = await ensureWhatsappContact(h as any, {
          patientId: id, phoneE164: updated.phoneE164,
        });
        await revokeWhatsappContacts(h as any, id, contactId);
      }
    }
    //  **حقلٌ إضافيٌّ لا يظهر إلّا حين يُطلَب صراحةً** — بقيّةُ المنادين
    //  (`new_service/store.ts` وغيرها) يستلمون الصفَّ كما كانوا يستلمونه
    //  دائماً، بلا حرفٍ زائد.
    return syncSoleCaseCost && updated ? { ...updated, caseCostSync } : updated;
  }

  /**
   * **الجسمُ الذرّيُّ للكاسكيد** — لقطاعةٍ مفتوحة من المستدعي، لا معاملةً
   * تفتحها هذه الدالّةُ نفسُها. `deletePatient` أدناه هو الغلافُ العامّ
   * المُختبَر (يفتح معاملتَه الخاصة وينادي هذه بلا حرفٍ في جسمها)، وهو
   * البابُ الذي تستعمله كلُّ استدعاءاتِ التطبيق واختباراتِه القائمة —
   * **لم يتغيّر بحرف**.
   *
   * ونفسُ الجسم حرفياً ينادِيه أيضاً `purgePatient`
   * (`server/patients/trash_store.ts`) من معاملته هو المفتوحة أصلاً: فقفلُ
   * صفّ المريض (`FOR UPDATE`) وفحصُ حالته وكتابةُ سطر تدقيق «حذف نهائي»
   * والهدمُ الكامل هنا **يقعون في معاملةٍ واحدة لا تنقسم أبداً** — تنجح
   * الأربعةُ معاً أو تتراجع الأربعةُ معاً، ولا يبقى سطرُ تدقيقٍ يزعم هدماً
   * لم يقع، ولا نصفَ هدمٍ صامت.
   */
  async deletePatientTx(tx: any, id: number): Promise<void> {
      // ══ بوابةُ المريض (ترحيل ٢٢٤) — **أوّلاً**، بالقاعدة الملزمة ══════════
      // الموعدُ يشير إلى المريض وقسمه والفرع، والاشتراكُ إلى الجهاز — فالاشتراكاتُ ثمّ الأجهزةُ ثمّ الكودُ والصندوقُ والمواعيد.
      // (ومحاولاتُ الدخول بمفتاح الرقم لا بالمريض: لا شيءَ يُحذف منها.)
      await tx.execute(sql`
        DELETE FROM patient_push_subscriptions
         WHERE device_id IN (SELECT id FROM patient_portal_devices WHERE patient_id = ${id})
      `);
      //  §4.kk — أوامرُ المشرف العام المنتظرة أو المقرَّرة على هذا الملفّ.
      await tx.execute(sql`DELETE FROM supervisor_action_requests WHERE patient_id = ${id}`);
      await tx.execute(sql`DELETE FROM patient_portal_devices WHERE patient_id = ${id}`);
      await tx.execute(sql`DELETE FROM patient_portal_access WHERE patient_id = ${id}`);
      await tx.execute(sql`DELETE FROM patient_inbox WHERE patient_id = ${id}`);
      //  وتذكيراتُ المواعيد (ترحيل ٢٣٧، §4.iu): «أُرسل» يتبع الموعد فقبله، وإعدادُ المريض.
      await tx.execute(sql`
        DELETE FROM patient_appointment_reminder_sends
         WHERE appointment_id IN (SELECT id FROM patient_appointments WHERE patient_id = ${id})
      `);
      await tx.execute(sql`DELETE FROM patient_reminder_settings WHERE patient_id = ${id}`);
      await tx.execute(sql`DELETE FROM patient_appointments WHERE patient_id = ${id}`);
      // ══ متابعةُ ما بعد المعاينة (ترحيل ٠٥٣) — **أوّلاً** ═══════════════
      // الجداول الثلاثة تشير إلى `patients` و`patient_cases`
      // و`patient_device_episodes` معاً، فلا موضع لها إلا قبل ثلاثتها. وهي
      // طبقةُ قرارٍ لا تاريخَ مالياً: تُحذف مع المريض ولا تمنع حذفه.
      // (القاعدة الملزمة في CLAUDE.md بعد حادثة «فشل في حذف المريض»:
      //  كل جدولٍ جديد بمفتاحٍ إلى المريض أو توابعه يُضاف هنا ويُختبَر.)
      // ══ طلباتُ مراجعة الطبيب (ترحيل ٠٥٥) — قبل كلّ مراسيها ═══════════
      // الصفّ يشير إلى المريض والحالة والحلقة وأمر التصنيع والزيارة
      // والمعاينة معاً، فلا موضع له إلّا قبلها جميعاً. وهو طبقةُ قرارٍ لا
      // تاريخَ مالياً: يُحذف مع المريض ولا يمنع حذفه.
      // (القاعدة الملزمة في CLAUDE.md: كل جدولٍ جديد بمفتاحٍ إلى المريض أو
      //  توابعه يُضاف هنا ويُختبَر بحذفٍ حقيقي على Postgres محلي.)
      // ══ طلباتُ الخصم والتبرّع (ترحيل ٠٥٨) ═══════════════════════════
      // مفتاحٌ أجنبيٌّ إلى `patients` ⟶ **موضعُه هنا إلزاماً**، وإلّا فشل
      // حذفُ كلّ مريضٍ طُلب له خصمٌ يوماً. وهو جدولُ إذنٍ وتدقيق لا دفترُ
      // مال: المالُ نفسُه في `cost_entries` و`payments` ويُحذف بمسارِه.
      // (القاعدة الملزمة في CLAUDE.md، ومُختبَرٌ بحذفٍ حقيقي محلياً.)
      await tx.execute(sql`
        DELETE FROM service_discount_requests WHERE patient_id = ${id}
      `);
      await tx.execute(sql`
        DELETE FROM medical_review_requests WHERE patient_id = ${id}
      `);
      // ══ سجلُّ التصحيح الإداريّ (ترحيل ٠٦٤) ═══════════════════════════
      // مفتاحٌ أجنبيٌّ إلى `patients` ⟶ **موضعُه هنا إلزاماً**، وإلّا فشل
      // حذفُ كلّ مريضٍ صُحّحت له عمليةٌ يوماً. ومراجعُه إلى المتابعة والحلقة
      // والأمر بلا مفاتيح، فلا ترتيبَ يفرضه غيرُ صفّ المريض نفسِه.
      // (القاعدة الملزمة في CLAUDE.md، ومُختبَرٌ بحذفٍ حقيقي محلياً.)
      await tx.execute(sql`
        DELETE FROM administrative_operation_reversals WHERE patient_id = ${id}
      `);
      //  ══ المبالغُ المعلَّقة ورحلتُها (ترحيل ٠٦٧) ═══════════════════════
      //  الحدثُ قبل صفّه (مفتاحٌ إلى `pending_service_charges`)، والصفُّ قبل
      //  `patient_cases` و`patients` (مفتاحان إليهما). والقاعدةُ الملزمة في
      //  CLAUDE.md تُوجب هذا السطر مع كلّ جدولٍ جديد يشير إلى المريض.
      await tx.execute(sql`
        DELETE FROM pending_service_charge_events WHERE patient_id = ${id}
      `);
      await tx.execute(sql`
        DELETE FROM pending_service_charges WHERE patient_id = ${id}
      `);
      await tx.execute(sql`
        DELETE FROM post_exam_followup_events WHERE patient_id = ${id}
      `);
      await tx.execute(sql`
        DELETE FROM price_change_requests WHERE patient_id = ${id}
      `);
      // ══ طلباتُ التصحيح الماليّ (ترحيل ٠٧١) ════════════════════════════
      // مفتاحٌ أجنبيٌّ حقيقيّ إلى `patients` ⟶ **موضعُه هنا إلزاماً**، وإلّا
      // فشل حذفُ كلّ مريضٍ صُحِّحت له دفعةٌ يوماً. وهو جدولُ طلبٍ وتدقيق لا
      // دفترُ مال: المالُ نفسُه في `payments` و`cost_entries` ويُحذف بمسارِه.
      // (القاعدة الملزمة في CLAUDE.md، ومُختبَرٌ بحذفٍ حقيقي محلياً.)
      await tx.execute(sql`
        DELETE FROM financial_correction_requests WHERE patient_id = ${id}
      `);
      //  طلباتُ الاسترجاع (ترحيل ١٩١، §4.fz) — ودفعةُ الاسترجاع المعتمدة صفٌّ في `payments` يُحذف معها أدناه.
      await tx.execute(sql`
        DELETE FROM patient_refund_requests WHERE patient_id = ${id}
      `);
      await tx.execute(sql`
        DELETE FROM post_exam_followups WHERE patient_id = ${id}
      `);

      const patientInvoices = await tx.select({ id: invoices.id }).from(invoices).where(eq(invoices.patientId, id));
      for (const inv of patientInvoices) {
        await tx.delete(invoiceItems).where(eq(invoiceItems.invoiceId, inv.id));
      }
      await tx.delete(invoices).where(eq(invoices.patientId, id));
      await tx.delete(installmentPlans).where(eq(installmentPlans.patientId, id));
      await tx.delete(payments).where(eq(payments.patientId, id));
      //  §4.im (ترحيل ٢٣١) — **مرفقاتُ المعاينة صراحةً قبل المستندات** (CLAUDE.md §٨): تشير إلى المريض بلا كاسكيد (والمستندُ يمحوها معه حزامَ أمان).
      await tx.execute(sql`DELETE FROM physio_exam_attachments WHERE patient_id = ${id}`);
      await tx.delete(documents).where(eq(documents.patientId, id));
      //  §4.hc (ترحيل ٢٠١) — **أجزاءُ الجلسات صراحةً قبل الجلسات** (CLAUDE.md §٨): تشير إلى البديل بلا كاسكيد (`NO ACTION`) فتُحذف قبله.
      await tx.execute(sql`DELETE FROM physio_plan_session_parts WHERE session_id IN (SELECT id FROM physio_plan_sessions WHERE patient_id = ${id})`);
      //  §4.hj (ترحيل ٢١٠) — **الأوراقُ المطبوعة والإقرارات صراحةً قبل النسخ والخطط** (CLAUDE.md §٨): تشير إلى النسخة والخطّة (والكاسكيدُ حزامُ أمان).
      await tx.execute(sql`DELETE FROM physio_plan_sheet_prints WHERE plan_id IN (SELECT id FROM physio_plans WHERE patient_id = ${id})`);
      await tx.execute(sql`DELETE FROM physio_plan_part_acks WHERE plan_id IN (SELECT id FROM physio_plans WHERE patient_id = ${id})`);
      //  جلساتُ تنفيذ خطط العلاج الطبيعي (ترحيل ١١١، §4.cn) تشير إلى الزيارة والخطّة — قبلهما، وبنودُها تتبعها بـ`ON DELETE CASCADE`.
      await tx.delete(physioPlanSessions).where(eq(physioPlanSessions.patientId, id));
      //  نسخُ خطط Opus (ترحيل ٢٠٠، §4.hb) — لا تُحذف إلّا من هنا أو مع خطّتها (`trg_ppv_nodelete`): البابُ مفتوحٌ لهذه المعاملة وحدها.
      await tx.execute(sql`SET LOCAL bcm.allow_plan_version_delete = 'on'`);
      await tx.delete(physioPlanVersions).where(eq(physioPlanVersions.patientId, id));
      //  اقتراحاتُ «اقترح خطّة» (ترحيل ١١٢، §4.co) — تشير إلى المريض والخطّة.
      await tx.delete(physioPlanSuggestions).where(eq(physioPlanSuggestions.patientId, id));
      //  تقييماتُ الخطط (ترحيل ١١٣، §4.cp) — تشير إلى المريض والخطّة.
      await tx.delete(physioAssessments).where(eq(physioAssessments.patientId, id));
      await tx.delete(visits).where(eq(visits.patientId, id));
      // Medical exams must go BEFORE patient_cases: medical_exams.case_id
      // points at the case row, and its children (addenda, revisions) point at
      // the exam. Deleting the exam rows here is the ONE legitimate hard-delete
      // path for a sealed record — and the BEFORE DELETE trigger from
      // migration 028 snapshots every row into medical_exams_forensic_log
      // (which has no FKs and survives), so even a full patient delete leaves
      // the clinical evidence behind.
      //  وظائفُ Opus (ترحيل ١٩٩، §4.ha) — مفتاحان إلى المعاينة والمريض، فقبل المعاينات (والخطّةُ تشير إليها بـ`SET NULL`). ووظيفةُ المريض
      //  على معاينته دائماً (الدمجُ ينقلهما معاً)، فسطرٌ واحدٌ بالمريض يكفي.
      await tx.delete(physioAgentJobs).where(eq(physioAgentJobs.patientId, id));
      //  مسوّداتُ المعاينة (ترحيل ٢٠٢، §4.he) — بعد الوظائف (تشير إليها `draft_id`) وقبل المعاينات (`signed_exam_id`).
      //  طلباتُ استعمال Bionic AI (ترحيل ٢٠٤، §4.hf) — تشير إلى المسوّدة والمعاينة والمريض، فقبلها كلِّها.
      await tx.delete(physioAiAccessRequests).where(eq(physioAiAccessRequests.patientId, id));
      await tx.delete(physioExamDrafts).where(eq(physioExamDrafts.patientId, id));
      const examRows = await tx.select({ id: medicalExams.id })
        .from(medicalExams)
        .where(eq(medicalExams.patientId, id));
      if (examRows.length > 0) {
        const examIds = examRows.map((e: { id: number }) => e.id);
        //  طلباتُ اعتماد العلامة الحمراء (ترحيل ١٩٨، §4.gz) — مفتاحان إلى المعاينة والمريض، فقبل المعاينات.
        await tx.execute(sql`
          DELETE FROM physio_exam_red_flag_reviews WHERE patient_id = ${id} OR exam_id IN (${sql.join(examIds.map((e: number) => sql`${e}`), sql`, `)})
        `);
        await tx.delete(medicalExamAddenda).where(inArray(medicalExamAddenda.examId, examIds));
        await tx.delete(medicalExamRevisions).where(inArray(medicalExamRevisions.examId, examIds));
        //  شواهدُ الإلغاء (ترحيل ٠٦١) — **صراحةً لا اتّكالاً على الكاسكيد**.
        //  الصفُّ يحمل مفتاحاً أجنبياً إلى `patients` أيضاً، فحذفٌ يعتمد على
        //  `ON DELETE CASCADE` من المعاينة وحده يبقى صحيحاً بالمصادفة: يكفي
        //  أن يتغيّر ترتيبُ سطرين هنا ليفشل حذفُ كلّ مريضٍ له معاينةٌ ملغاة.
        //  (القاعدة الملزمة في CLAUDE.md بعد حادثة 2026-07-26.)
        await tx.delete(medicalExamCancellations)
          .where(inArray(medicalExamCancellations.examId, examIds));
        await tx.delete(medicalExams).where(eq(medicalExams.patientId, id));
      }
      // ══ سلسلة الحلقة (migration 049) — الترتيب هنا **ليس تفضيلاً** ══════
      // بعد حلقات الأجهزة صارت السلسلة ثلاثية:
      //     أمر التصنيع / قيد الكلفة  ⟶  الحلقة  ⟶  الحالة
      // فكان `patient_cases` يُحذف قبل الأوامر والقيود، وذلك يعمل ما دامت
      // الأوامر لا تشير إلى الحالات. الآن تشير إليها **بواسطة الحلقة**، فحذف
      // الحالة أوّلاً يكسر مفتاح الحلقة ويُسقط حذف المريض كلّه — وهو العطب
      // الذي عاشه هذا المشروع مرّة (كاسكيد الصادر في المرحلة ٢١٠).
      //
      // الترتيب الملزم: الدفعات والزيارات (تشيران إلى الحلقة) قبلُ ✅ ثم
      // الأوامر ثم القيود ثم **الحلقات** ثم الحالات.
      // (والمعاينة لا تحمل مفتاحاً إلى الحلقة — لقطةُ رقم — فموضعها حرّ،
      //  ويبقى قبل الحالات لأن `case_id` فيها مفتاحٌ حقيقي.)

      // Manufacturing work orders (and their append-only history / rework) hold a
      // FK to the patient, so they must be removed for a full patient delete —
      // otherwise the delete fails. (The append-only rule protects a LIVE order's
      // trail, not a patient being permanently deleted.)
      const woRows = await tx.select({ id: prostheticWorkOrders.id })
        .from(prostheticWorkOrders)
        .where(eq(prostheticWorkOrders.patientId, id));
      if (woRows.length > 0) {
        const woIds = woRows.map((w: { id: number }) => w.id);
        await tx.delete(prostheticWorkHistory).where(inArray(prostheticWorkHistory.workOrderId, woIds));
        await tx.delete(prostheticReworkEvents).where(inArray(prostheticReworkEvents.workOrderId, woIds));
        //  طلباتُ «إعادة قالب» (ترحيل ٢٤٤، §4.jq) تشير إلى الأمر — تُحذف قبله.
        await tx.delete(socketRemakeRequests).where(inArray(socketRemakeRequests.workOrderId, woIds));
        //  طلباتُ سقف المتأخّرين وإشاراتُ مدير الفرع عليها (ترحيل ٢٤٦، §4.jt) — الإشاراتُ ثمّ الطلباتُ ثمّ الأمر.
        await tx.execute(sql`DELETE FROM expert_late_exclusion_acks WHERE request_id IN
          (SELECT id FROM expert_late_cap_requests WHERE work_order_id = ANY(${`{${woIds.join(",")}}`}::int[]))`);
        await tx.execute(sql`DELETE FROM expert_late_cap_requests WHERE work_order_id = ANY(${`{${woIds.join(",")}}`}::int[])`);
        await tx.delete(prostheticWorkOrders).where(eq(prostheticWorkOrders.patientId, id));
      }
      // Cost-ledger rows FK the patient (migration 033) and their money
      // vanishes from every total with the row, so they go with it too.
      // **ونُقلت إلى هنا** لأنها صارت تشير إلى الحلقة (049).
      await tx.delete(costEntries).where(eq(costEntries.patientId, id));
      // الحلقات: بعد كل ما يشير إليها، وقبل الحالات التي تشير هي إليها.
      await tx.delete(patientDeviceEpisodes).where(eq(patientDeviceEpisodes.patientId, id));
      // patient_cases must go AFTER payments/visits/exams (their case_id FKs
      // point here), AFTER the device episodes, and BEFORE the patient row.
      await tx.delete(patientCases).where(eq(patientCases.patientId, id));
      // Remaining FK holders that used to make the delete fail silently:
      // follow-up calls, treatment plans, and survey responses (+answers) go
      // with the patient; journal lines are ACCOUNTING history and must
      // survive — detach them from the patient instead of deleting.
      //  ══ **إتاحةُ الفروع الإضافية** (ترحيل ٠٨٠) — **صراحةً لا اتّكالاً
      //  على `ON DELETE CASCADE`**: الكاسكيدُ في القاعدة حزامُ أمان، والقاعدةُ
      //  الملزمة (CLAUDE.md §٨، بعد حادثة ٢٠٢٦-٠٧-٢٦) توجب أن يمرّ كلُّ جدولٍ
      //  يحمل مفتاحاً إلى `patients` بهذا المسار المُختبَر بنفسه.
      await tx.delete(patientBranchAccess).where(eq(patientBranchAccess.patientId, id));
      await tx.delete(followUpCalls).where(eq(followUpCalls.patientId, id));
      await tx.delete(treatmentPlans).where(eq(treatmentPlans.patientId, id));
      //  §4.hc (ترحيل ٢٠١) — **بدائلُ خطط المريض وإسنادُ أجزائها صراحةً قبل الخطط** (والكاسكيدُ حزامُ أمان). وبديلُ «كلّ خطط المُسنَد» (`plan_id` فارغ)
      //  لا يخصّ مريضاً — غيابُ معالج — فيبقى.
      await tx.execute(sql`DELETE FROM physio_plan_substitutions WHERE plan_id IN (SELECT id FROM physio_plans WHERE patient_id = ${id})`);
      await tx.execute(sql`DELETE FROM physio_plan_part_assignments WHERE plan_id IN (SELECT id FROM physio_plans WHERE patient_id = ${id})`);
      //  خططُ العلاج الطبيعي الجديدة (ترحيل ١٠٩، §4.cm) — أجهزتُها ومنفّذوها يتبعونها بـ`ON DELETE CASCADE`.
      await tx.delete(physioPlans).where(eq(physioPlans.patientId, id));
      const respRows = await tx.select({ id: surveyResponses.id })
        .from(surveyResponses)
        .where(eq(surveyResponses.patientId, id));
      if (respRows.length > 0) {
        const respIds = respRows.map((r: { id: number }) => r.id);
        await tx.delete(surveyAnswers).where(inArray(surveyAnswers.responseId, respIds));
        await tx.delete(surveyResponses).where(eq(surveyResponses.patientId, id));
      }
      //  ══ **إقصاءُ مالِ هذا المريض عن القوائم الفعّالة إلى الأبد**
      //  (مراجعة ٢٠٢٦-٠٨-٢٤ — راجع `server/accounting/ledger.ts:
      //  PATIENT_DELETION_EXCLUSION`) ═══════════════════════════════════
      //  **قبل** نزع الرابط في السطر التالي — بعده لا سبيل لمعرفة أن هذا
      //  القيد كان مالَ هذا المريض، فيعود صامتاً إلى ميزان المراجعة.
      //
      //  تُوسَم القيودُ التي كانت **كلُّ** أسطرها لهذا المريض وحده — الحالةُ
      //  التي يكتبها كلُّ كاتبٍ آليّ (دفعة · فاتورة · دفعةُ فاتورة) دائماً —
      //  فالإقصاءُ على القيد الكامل لا يكسر توازنَ مدينه ودائنه أبداً.
      //  **وقيدٌ يدويّ خلط عدّة مرضى في أسطره لا يُوسَم**: لا نخمّن نصيبَ
      //  مريضٍ واحدٍ من قيدٍ مختلط، ولا يختفي مالُ مريضٍ آخرَ فعّالٍ شاركه.
      await tx.execute(sql`
        UPDATE journal_entries SET purged_patient_money = TRUE
         WHERE id IN (
           SELECT jl.entry_id FROM journal_lines jl
            GROUP BY jl.entry_id
           HAVING COUNT(*) FILTER (WHERE jl.patient_id IS DISTINCT FROM ${id}) = 0
                  AND COUNT(*) FILTER (WHERE jl.patient_id = ${id}) > 0
         )
      `);
      await tx.update(journalLines).set({ patientId: null }).where(eq(journalLines.patientId, id));
      // The event log FKs the patient (migration 044). It is the patient's own
      // narrative, so it goes with them. Nothing references patient_events, so
      // its position here is free — it only has to precede the patient row.
      // NOTE: the append-only trigger guards UPDATE only, never DELETE —
      // guarding DELETE would have broken patient deletion for every user,
      // which this project has already lived through once.
      // الصادر **قبل الأحداث وجهات الاتصال معاً**: يحمل مفتاحاً إلى كليهما،
      // فحذف أيٍّ منهما قبله يكسر مفتاحه ويُسقط حذف المريض كلّه. (أمسكه
      // اختبار الحذف الكامل في `test:notifications` — وهو سبب وجود القاعدة
      // الملزمة في CLAUDE.md.)
      await tx.delete(patientNotificationDeliveries).where(eq(patientNotificationDeliveries.patientId, id));
      await tx.delete(patientEvents).where(eq(patientEvents.patientId, id));
      // هوية التواصل (migration 047) — حذفٌ صريح لا كاسكيد صامت: القاعدة
      // الملزِمة في هذا المشروع أن كل جدول جديد يشير إلى `patients` يُضاف
      // هنا بيده، فنسيانُه يُكشَف باختبار حذفٍ حقيقي لا بعطلٍ عند مستخدم.
      await tx.delete(patientLinkTokens).where(eq(patientLinkTokens.patientId, id));
      await tx.delete(patientContacts).where(eq(patientContacts.patientId, id));
      // الأسماء البديلة (migration 052) — بنفس القاعدة الملزِمة. وحذفٌ لا
      // إبقاء: ملفٌّ حُذف حقاً لا يبقى رمزٌ يدلّ عليه. والتسلسل لا يرجع،
      // فلا يُعاد الرمز المحذوف لمريضٍ آخر أبداً.
      await tx.delete(patientCodeAliases).where(eq(patientCodeAliases.patientId, id));
      await tx.delete(patients).where(eq(patients.id, id));
  }

  async deletePatient(id: number): Promise<void> {
    // ONE transaction: a patient delete either fully completes or leaves
    // NOTHING destroyed. Previously each child delete auto-committed, so a
    // late FK failure (e.g. the patient_cases reference added in migration
    // 017) would leave the patient stripped of payments/visits/documents but
    // still present — irreversible partial destruction.
    //
    // الغلافُ العامّ — يفتح معاملتَه الخاصّة وينادي الجسمَ الذرّيَّ أعلاه.
    // هذا هو البابُ الذي تستعمله كلُّ نقاط REST واختباراتُ الكاسكيد القائمة
    // — بلا حرفٍ تغيّر فيه. ومَن يحتاج ضمّ الهدم إلى معاملةٍ أوسع (مثل
    // `purgePatient` بعد قفل الصفّ وكتابة سطر التدقيق) ينادي `deletePatientTx`
    // مباشرةً من معاملته المفتوحة هو، لا هذه الدالّة.
    await db.transaction(async (tx) => {
      await this.deletePatientTx(tx, id);
    });
  }

  // Adds a case type (amputee / medical_support / physiotherapy) to an
  // EXISTING patient — the one-person-one-record principle: the same human
  // never gets a second patient row just because a new service type started.
  //
  // **صدقُ القرار (تصحيحٌ معماريّ)** — هذه الدالّةُ **بلا سلطةٍ مالية** الآن،
  // ولا يمكن لأيّ منادٍ — حاضرٍ أو مستقبليّ — أن يحوّلها إلى كاتبِ مال:
  // لا `serviceCost` ولا `paidNow` في عقدها، فلا تلمس `patients.total_cost`،
  // ولا تُنشئ `cost_entries`، ولا `payments`. الحالةُ الجديدة تُفتح بكلفةِ
  // صفرٍ دائماً؛ التسعيرُ والقبضُ من مسار الخدمة أو الدفعة المخصَّص لا من
  // هنا. Atomic: flags + case activation + (for manufacturing types) the
  // work order and its first history row all commit together.
  async addPatientCaseType(params: {
    patientId: number;
    caseType: "amputee" | "medical_support" | "physiotherapy";
    fields: Partial<InsertPatient>;
    expertUserId?: number | null;
    expectedDeliveryDate?: string | null;
    performedBy: number | null;
    skipWorkOrder?: boolean;
    /**
     * **فرعُ الحركة** (ترحيل ٠٨٠) — تُنسَب إليه الحالةُ الجديدة وزيارةُ
     * العلامة وأمرُ التصنيع. يحسمه المنادي بـ`resolveActingBranchId`؛
     * وغيابُه ⟶ فرعُ التسجيل، وهو السلوكُ القائم قبل هذا الإصلاح بحرفه.
     */
    actingBranchId?: number | null;
    /** اسمُ الفاعل — لسطر إتاحة الملفّ لفرع القسم (§4.gv). */
    performedByName?: string | null;
  }): Promise<{ patient: Patient; workOrderId: number | null; caseBranchId: number | null; caseBranchMoved: boolean }> {
    const { patientId, caseType, fields } = params;
    return await db.transaction(async (tx) => {
      const [existing] = await tx.select().from(patients).where(eq(patients.id, patientId));
      if (!existing) throw new Error("المريض غير موجود");
      if (existing.deletedAt) throw new Error(PATIENT_IN_TRASH_ERROR);
      //  ══ **الحركةُ الجديدة في فرعها** (إصلاحٌ ٢٠٢٦-٠٩-٢٤) ══════════════
      //  موظّفُ بغداد يضيف نوعَ حالةٍ لمريضٍ مسجَّلٍ في ذي قار ومُتاحٍ لها:
      //  الحالةُ الجديدة وعلامتُها في بغداد — فيقع طلبُ المعاينة المرافق
      //  لها (المنسوبُ لفرع الحركة) مع حالته في الطوابير نفسِها، لا في
      //  فرعٍ لم يعمل فيه. **والحالةُ القائمة لا يتحرّك فرعُها** (تُفعَّل).
      const opBranchId = params.actingBranchId ?? existing.branchId;

      const flagPatch: any = { ...fields };
      if (caseType === "amputee") flagPatch.isAmputee = true;
      else if (caseType === "medical_support") flagPatch.isMedicalSupport = true;
      else flagPatch.isPhysiotherapy = true;
      //  لا لمسَ لـ`totalCost` هنا بعد اليوم — القرارُ فقط، بلا كلفة.

      const [patient] = await tx.update(patients)
        .set(flagPatch)
        .where(eq(patients.id, patientId))
        .returning();

      const caseLabel = caseType === "amputee" ? "أطراف صناعية"
        : caseType === "medical_support" ? "مساند طبية" : "علاج طبيعي";

      // Create (or top up) the independent case row for this type, with THIS
      // service's cost and details — so the new case is fully isolated with its
      // own balance from the moment it's added (Phase 3).
      const caseTypeKey = caseType === "amputee" ? "prosthetic"
        : caseType === "medical_support" ? "medical_support" : "physiotherapy";
      const detailsForType: Record<string, any> = caseTypeKey === "prosthetic" ? {
        amputationSite: patient.amputationSite, prostheticType: patient.prostheticType,
        siliconType: patient.siliconType, siliconSize: patient.siliconSize,
        suspensionSystem: patient.suspensionSystem, footType: patient.footType,
        footSize: patient.footSize, kneeJointType: patient.kneeJointType, injurySide: patient.injurySide,
        injuryCause: patient.injuryCause, injuryDate: patient.injuryDate, injuryType: patient.injuryType,
      } : caseTypeKey === "medical_support" ? {
        supportType: patient.supportType, injurySide: patient.injurySide,
        injuryCause: patient.injuryCause, injuryDate: patient.injuryDate,
      } : {
        diseaseType: patient.diseaseType, injuryType: patient.injuryType, injuryArea: patient.injuryArea,
        injuries: patient.injuries, treatmentType: patient.treatmentType,
      };
      const cleanDetails = Object.fromEntries(Object.entries(detailsForType).filter(([, v]) => v !== null && v !== undefined && v !== ""));
      //  حالةٌ قائمة أصلاً ⟵ قرارٌ يفعّلها بلا لمسِ كلفتها، **ومغلقةٌ تُفتَح مُدقَّقةً** (§4.ar البندان ٣ و٣٣):
      //  إضافةُ نوع الحالة عودةٌ للخدمة. وغائبةٌ ⟵ تُفتَح **بكلفةِ صفر دائماً** — لا مصدرَ تسعيرٍ هنا.
      //  **والقسمُ الغائب في فرعه** (§4.gv د): علاجٌ طبيعيّ من فرعٍ بلا علاجٍ طبيعيّ، أو أطرافٌ ومساند من مركز العلاج الطبيعيّ ⟵ فرعُ القسم
      //  بالمدينة ويُتاح له الملفّ. والزيارةُ العلامة وأمرُ التصنيع في فرع الحركة كما كانا — القسمُ وحده يتحرّك.
      const home = await routeNewCaseBranchTx(tx, {
        patientId, caseType: caseTypeKey, actingBranchId: opBranchId,
        actor: { userId: params.performedBy, userName: params.performedByName ?? null }, via: "«إضافة خدمة جديدة»",
      });
      const ensuredCase = (await ensureCaseTx(tx, {
        patientId, caseType: caseTypeKey, branchId: home.branchId,
        create: { cost: 0, details: cleanDetails, costSource: "auto" },
        reopen: { reason: "إضافة نوع حالة", actor: { userId: params.performedBy } },
      }))!;
      const caseId: number = ensuredCase.id;

      //  لا قيدَ كلفةٍ هنا بعد اليوم — راجع صدقَ القرار في توثيق الدالّة
      //  أعلاه. التسعيرُ من مسار الخدمة المخصَّص وحده.

      // Timeline marker so the patient's history shows when the new case
      // type started — attributed to the new case.
      await tx.insert(visits).values({
        patientId,
        branchId: opBranchId,
        caseId,
        details: "إضافة نوع حالة",
        notes: `إضافة نوع حالة: ${caseLabel}`,
      });

      //  ولا دفعةَ هنا كذلك — القبضُ من مسار الدفعة المخصَّص وحده.

      // Manufacturing types get a work order assigned to ONE expert, with
      // the first history row — same shape as new-patient registration.
      // Consultation-only additions skip the work order entirely (created
      // later via "بدء التصنيع" once the patient commits).
      let workOrderId: number | null = null;
      if (caseType !== "physiotherapy" && !params.skipWorkOrder) {
        if (!params.expertUserId) throw new Error("يجب اختيار الخبير المسؤول عن التصنيع");
        const [wo] = await tx.insert(prostheticWorkOrders).values({
          patientId,
          branchId: opBranchId,
          expertUserId: params.expertUserId,
          serviceType: caseType === "amputee" ? "prosthetic" : "medical_support",
          status: "active",
          currentStage: FIRST_STAGE,
          expectedDeliveryDate: params.expectedDeliveryDate ?? null,
          assignedBy: params.performedBy,
        }).returning();
        const [created] = await tx.insert(prostheticWorkHistory).values({
          workOrderId: wo.id,
          actionType: "created",
          fromStage: null,
          toStage: FIRST_STAGE,
          notes: `إنشاء أمر تصنيع عند إضافة نوع حالة (${caseLabel}) لمريض موجود`,
          performedBy: params.performedBy,
        }).returning({ id: prostheticWorkHistory.id });
        // مسار إنشاء ثالث للأمر — والمريض يستحقّ خبر فتحه مهما كان الباب.
        await recordOrderCreatedEvent(tx, {
          order: wo, stage: FIRST_STAGE, historyId: created.id,
        });
        //  §4.jt — خبيرٌ فوق حدّ المتأخرين ⟵ الأمرُ ينتظر اعتمادَ المالك.
        await holdAssignmentIfOverCapTx(tx, { orderId: wo.id, expertUserId: params.expertUserId, previousExpertUserId: null, actorUserId: params.performedBy ?? null });
        workOrderId = wo.id;
      }

      return { patient, workOrderId, caseBranchId: ensuredCase.branchId, caseBranchMoved: home.moved };
    });
  }

  // Post-exam "تخصيص الطرف/المسند": the doctor decided the device specs and the
  // patient agreed to buy, so reception now (in ONE step) records the device
  // details + the price + assigns the expert. Updates the patient's device
  // fields, sets the (existing) case's cost to the agreed price and adjusts
  // total_cost by the delta, refreshes the case details, and creates the work
  // order for the chosen expert (NO delivery date — the expert commits to that
  // at the mold stage). All atomic.
  /**
   * «تخصيص وإسناد خبير» — البيع وفتح أمر التصنيع في معاملة واحدة.
   *
   * ══ وضعان، لا نسختان من الدالّة ═══════════════════════════════════════
   * **القديم** (`deviceEpisodeId = null`): سلوكٌ لم يتغيّر بحرف، بما فيه
   * فخّ ترحيل ٠١٧. أغلب المرضى عليه، ولا يُعاد تفسير رقمٍ تاريخي واحد.
   *
   * **الجديد** (`deviceEpisodeId != null`): جهازٌ حيّ له هويّته. والفرق
   * المحاسبي هو جوهر المرحلة كلّها:
   *
   *     `patient_cases.cost`  تراكمُ عمر الاختصاص كلّه
   *     `episode.agreed_cost` سعرُ **جهازٍ واحد**
   *
   * فالكتابة `case.cost = السعر الجديد` — وهي ما يفعله المسار القديم —
   * تبتلع تاريخ ما قبله: مريضٌ اشترى طرفاً بمليون ثم عاد لطرفٍ بمليون
   * ونصف يصير مجموعه مليوناً ونصف لا مليونين ونصف. ولذلك يُحسب الفرق
   * على **الحلقة** لا على الخيط:
   *
   *     episodeDelta = السعر الجديد − سعر الحلقة السابق
   *
   * ثم يُضاف الفرق إلى الخيط وإلى مجموع المريض، ويُكتب السعر كاملاً على
   * الحلقة وحدها. والطرح من سعر الحلقة السابق (صفرٍ في أول تخصيص) هو ما
   * يجعل تصحيحاً لاحقاً على الحلقة نفسها لا يُحتسب مرّتين.
   */
  /**
   * **بيعُ الجهاز — نصفان لا واحد** (المرحلة الثالثة).
   *
   * ══ لماذا انفصلا ═════════════════════════════════════════════════════
   * كانت هذه الدالّة تجمع فعلين وقعا دائماً معاً فبَدَوا فعلاً واحداً:
   *   **(أ) بدءُ العمل** — حارسُ الأمر النشط · انتقالُ الحلقة · أمرُ التصنيع
   *        وسجلُّه وحدثُه.
   *   **(ب) دخولُ المال** — `patients.total_cost` · كلفةُ الحالة · قيدُ
   *        الدفتر · كلفةُ الحلقة المقيَّدة.
   *
   * ومسارُ «بلا معاينة» (٠٦٥ + ٠٦٧) يفصلهما زماناً: **العمليةُ تمضي لحظةَ
   * تسجيلها، والمالُ ينتظر اعتمادَ طبيبٍ مخوَّل**. فبقاؤهما ملتحمين كان
   * يعني أحدَ سوءين — إمّا أن ينتظر المريضُ الطبيبَ ليبدأ جهازُه (وهو ما
   * جاء المسارُ لينهيه)، وإمّا أن تُنسَخ محاسبةُ البيع في مكانٍ ثانٍ.
   *
   * ══ ومسارُ المعاينة لم يتغيّر بحرف ═══════════════════════════════════
   * `assignManufacturing` تبقى **هي هي**: تركّب النصفين في المعاملة نفسِها
   * بالترتيب نفسِه، فتُنتج ما كانت تُنتجه بالضبط — أمراً واحداً وقيداً
   * واحداً وكلفةً واحدة.
   *
   * **ومصدرُ الحقيقة واحد** لكلٍّ من: حارسِ الأمر النشط · انتقالِ الحلقة ·
   * إنشاءِ الأمر وسجلِّه · حسابِ الفرق · مجموعِ المريض · كلفةِ الحالة ·
   * قيدِ الدفتر. **ولا محاسبةَ ثانية في أيّ مكان.**
   */
  async assignManufacturing(params: {
    patientId: number;
    serviceType: "prosthetic" | "medical_support";
    fields: Partial<InsertPatient>;
    cost: number;
    expertUserId: number;
    assignedBy: number | null;
    /**
     * الحلقةُ الحيّة. **هذه الدالّةُ نفسُها لا تحلّها ولا تخمّنها** — تثق
     * بما مرّره المُستدعي وتعيد التحقّق الكامل منه تحت القفل
     * (`startDeviceSaleOperationallyTx`) فترفض ٤٠٩ متى تغيّرت حالتُها أو
     * لم تعد تخصّ هذا المريض/الخدمة.
     *
     * ومَن يُنشئ هذه القيمة مسؤوليّتُه (ترحيل ٠٧٣): `resolveIntendedOpenEpisode`
     * عند نقطة الاتصال — معرّفٌ صريح من العميل يُتحقَّق منه، أو حلٌّ تلقائيّ
     * حين توجد حلقةٌ واحدة مفتوحة فقط. **لا `getOpenDeviceEpisode`
     * (`LIMIT 1` بلا ترتيب) بعد اليوم لمسارٍ يختار جهازاً**: مذ رُفع
     * `uq_pde_case_open` صار الخيطُ قد يحمل حلقتين مفتوحتين معاً، فاختيارُ
     * إحداهما ضمناً تخمينٌ على جهازٍ لم يُسأل عنه أحد.
     */
    deviceEpisodeId?: number | null;
    /**
     * معاملةُ المُستدعي، إن كان البيع جزءاً من عمليةٍ أكبر.
     *
     * اعتمادُ الشراء في «متابعة ما بعد المعاينة» يجب أن ينتج الأمرَ وسجلَّ
     * الاعتماد **معاً أو لا شيء**: `converted` بلا تصنيع كذبة، وتصنيعٌ بلا
     * سجلِّ اعتماد ثقبٌ في التدقيق. فيمرّر مُستدعيه معاملته فيصيران حدثاً
     * واحداً — **بلا نسخ منطق التصنيع، وبلا تغيّرٍ لأي مُستدعٍ قائم**:
     * مَن لا يمرّر شيئاً يفتح معاملته كما كان دائماً.
     */
    tx?: DbTransactionLike;
    /** الفرعُ الذي تقع فيه العملية (ترحيل ٠٨٠) — غيابُه = فرعُ التسجيل. */
    actingBranchId?: number | null;
    /**
     * **زيارةُ «شراء طرف/مسند» في المعاملة نفسِها** (§4.aw) — يمرّرها بابا الشراء بحضور المريض («تم الشراء»
     * و«تخصيص الطرف»). وتنفيذُ خصمٍ موروثٍ معتمَد لا يمرّرها: ليس حضوراً.
     */
    recordAttendance?: boolean;
  }): Promise<{ patient: Patient; workOrderId: number; deviceEpisodeId: number | null }> {
    const body = async (tx: any) => {
      const op = await startDeviceSaleOperationallyTx(tx, {
        patientId: params.patientId,
        serviceType: params.serviceType,
        fields: params.fields,
        expertUserId: params.expertUserId,
        assignedBy: params.assignedBy,
        deviceEpisodeId: params.deviceEpisodeId ?? null,
        actingBranchId: params.actingBranchId ?? null,
      });
      const { patient } = await applyDeviceSaleFinancialsTx(tx, {
        operation: op, cost: params.cost,
      });
      if (params.recordAttendance) {
        await recordAttendanceVisitTx(tx, {
          patientId: params.patientId, caseId: op.caseId, branchId: op.branchId,
          deviceEpisodeId: op.episodeId, reason: devicePurchaseReason(params.serviceType),
          createdBy: params.assignedBy,
        });
      }
      return { patient, workOrderId: op.workOrderId, deviceEpisodeId: op.episodeId };
    };
    return params.tx ? await body(params.tx) : await db.transaction(body);
  }

  // ADMIN-ONLY case-type deletion («حذف نوع حالة») — also the cleaner for
  // GHOST cases left by the old destructive edit (flag wiped, case row kept).
  //
  // ══ **السقالةُ تُسحَب، والتاريخُ يُحمى** (المرحلة الثالثة — تدقيق
  //    ٢٠٢٦-٠٩-١٢: CASEDEL-01/02/03/05 · INT-06) ═══════════════════════════
  // كان الحارسُ `caseHasEpisodes` — وجودُ صفٍّ واحد في `patient_device_episodes`
  // مهما كانت حالتُه. والتطبيقُ **يفتح الحلقةَ تلقائياً** عند «إضافة نوع حالة»
  // أو «طلب جهاز»، فخطأُ إدخالٍ في ثانية صار غيرَ قابلٍ للتراجع إلى الأبد —
  // ولا إلغاءُ الحلقة يفكّه (الملغاةُ صفٌّ أيضاً)، ولا التصحيحُ الإداريّ يبلغه
  // (لا بيعَ ليُعكَس). فصار القرارُ قاعدةً واحدة في `patient_cases/disposal.ts`:
  // **الخلودُ يُكتسَب بالتاريخ لا بوجود الصفّ.**
  //
  // Safety model:
  //   - `classifyCaseDisposal` تُنادى **داخل المعاملة وتحت قفل المريض** —
  //     حالةُ الشاشة ليست حدَّ أمان: بين العرض والضغطة قد يوقّع طبيبٌ معاينةً
  //     أو يُفتَح أمرُ تصنيع. وهي تشمل الحارسين القديمين (أوامرُ التصنيع
  //     والدفعاتُ الموسومة) بنصّهما، وتزيد: المعاينةُ، والمتابعةُ، والمبلغُ
  //     المعلَّق، وطلبُ الخصم، والحلقةُ ذاتُ التاريخ، وطلبُ المراجعة المحسوم.
  //   - القابلُ للسحب يُزال هو **وسقالتُه وحدها**: حلقاتٌ لا يشير إليها شيء،
  //     وطلباتُ مراجعةٍ معلَّقةٌ تُسحَب (لا تُمحى — ترحيل ٠٧٩)، وزيارةُ
  //     العلامة تُحذف ناعماً.
  //   - The case's visits/payments are re-pointed to the remaining case
  //     (physio first) or detached (case_id NULL) — never deleted.
  //   - Cost: 'manual' (a priced business event) is SUBTRACTED from
  //     total_cost (undoing the event); 'auto' (an aggregate-split remnant)
  //     is MOVED onto the remaining case so total_cost — and the reports —
  //     stay untouched. No remaining case → subtract.
  //   - The type's flag AND its detail columns are cleared so no signal
  //     resurrects the case on the next sync.
  async deleteCaseType(
    patientId: number,
    caseType: "prosthetic" | "medical_support" | "physiotherapy",
    actor?: {
      userId?: number | null; userName?: string | null; reason?: string | null;
      /**
       *  **حارسُ الطلبات المنتظرة تحت القفل نفسِه** (البند ١، مراجعة Codex على #425): سحبُ القسم عبر
       *  العلاج الطبيعي يشترط أن تكون طلباتُ القسم المنتظرةُ طبيباً **هي بعينها** ما أكّده الطبيب،
       *  وألّا تكون عليه عمليةُ «بلا معاينة» منتظرة. يُفحَص **داخل** المعاملة بعد قفل صفّ القسم —
       *  وفتحُ طلبٍ (`startDeviceEpisodeTx`) يقفل الصفَّ نفسَه — فلا يولد طلبٌ بين الفحص والحذف.
       */
      pendingGuard?: { expectedExamEpisodeIds: number[] };
    },
    /**
     *  **معاملةُ المُستدعي** (تنقيحُ المعاينة، §4.hd) — يجري الجسمُ نقطةَ حفظٍ داخلها: حارسٌ يردّ السحبَ يُرجع ما كتبه وحده
     *  ولا يُسقط معاملةَ المُستدعي. وبلاها معاملتُه كما كانت.
     */
    outerTx?: any,
  ): Promise<{ movedRows: number; disposed: CaseScaffolding }> {
    return await ((outerTx ?? db) as typeof db).transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(919, ${patientId})`);
      const [p] = await tx.select().from(patients).where(eq(patients.id, patientId));
      if (!p) throw new Error("المريض غير موجود");
      if (p.deletedAt) throw new Error(PATIENT_IN_TRASH_ERROR);
      //  **`FOR UPDATE`**: القفلُ نفسُه الذي يأخذه فتحُ طلب جهازٍ على هذا القسم — والصفُّ يُحذف بعد
      //  أسطرٍ على كلّ حال، فأخذُه من البداية لا يغيّر شيئاً غيرَ أن يُسلسِل الاثنين.
      const [row] = await tx.select().from(patientCases)
        .where(and(eq(patientCases.patientId, patientId), eq(patientCases.caseType, caseType)))
        .for("update");
      if (!row) throw new Error("لا توجد حالة من هذا النوع لهذا المريض");
      if (actor?.pendingGuard) {
        const w = await tx.execute(sql`
          SELECT id, (service_path IS NOT DISTINCT FROM 'no_exam') AS no_exam
            FROM patient_device_episodes
           WHERE case_id = ${row.id} AND status = 'awaiting_exam'
        `);
        const rows = (w.rows ?? []) as any[];
        if (rows.some((x) => x.no_exam)) {
          throw new Error("على القسم السابق عمليةٌ «بلا معاينة» مفتوحة");
        }
        const now = rows.map((x) => Number(x.id)).sort((a, b) => a - b);
        const want = Array.from(new Set(actor.pendingGuard.expectedExamEpisodeIds.map(Number)))
          .sort((a, b) => a - b);
        if (now.length !== want.length || now.some((v, i) => v !== want[i])) {
          throw new Error("على القسم السابق طلبُ جهازٍ ينتظر معاينته، ولم يُؤكَّد أن تسجيله خطأ");
        }
      }

      //  **القرارُ يُؤخَذ هنا، تحت القفل، لا قبله.** ويُرفَض قبل أيّ كتابة،
      //  فالمردودُ لا يترك أثراً — لا نصفَ تنظيف.
      const verdict = await classifyCaseDisposal(tx, {
        patientId, caseId: row.id, caseType,
      });
      if (!verdict.disposable) throw new CaseDisposalBlockedError(verdict.blocker);

      const reason = (actor?.reason ?? "").trim()
        || "سُحب نوع الحالة من ملفّ المريض (خطأُ إدخال)";
      await disposeCaseScaffolding(tx, {
        scaffolding: verdict.scaffolding,
        reason,
        actor: { userId: actor?.userId ?? null, userName: actor?.userName ?? null },
      });

      const others = await tx.select().from(patientCases)
        .where(and(eq(patientCases.patientId, patientId), sql`${patientCases.id} <> ${row.id}`));
      const target = others.find((c) => c.caseType === "physiotherapy") ?? others[0] ?? null;

      const rp = await tx.update(payments).set({ caseId: target?.id ?? null }).where(eq(payments.caseId, row.id)).returning({ id: payments.id });
      const rv = await tx.update(visits).set({ caseId: target?.id ?? null }).where(eq(visits.caseId, row.id)).returning({ id: visits.id });

      const cost = row.cost || 0;
      if (cost > 0) {
        if (row.costSource !== "manual" && target) {
          await tx.update(patientCases).set({ cost: (target.cost || 0) + cost, updatedAt: new Date() }).where(eq(patientCases.id, target.id));
          //  ══ **وقيودُ الدفتر تتبع كلفتَها** (المراجعةُ الشاملة ٢٠٢٦-١٠-٠٢، §4.bo) ══
          //  الكلفةُ انتقلت إلى القسم الباقي، وقيودُها كانت تبقى على صفٍّ يُحذف بعد أسطر فتصير `case_id = NULL`
          //  (ترحيل ٠٥٦) — فتخرج من إيراد الأقسام. فتُنقل معها، كما ينقلها الدمج.
          await tx.update(costEntries).set({ caseId: target.id }).where(eq(costEntries.caseId, row.id));
        } else {
          const reduction = Math.min(cost, p.totalCost || 0);
          await tx.update(patients).set({ totalCost: Math.max(0, (p.totalCost || 0) - cost) }).where(eq(patients.id, patientId));
          if (reduction > 0) {
            //  بلا إسنادٍ عمداً (ترحيل ٠٥٦): صفُّ الحالة يُحذف بعد أسطر،
            //  فمفتاحٌ إليه ينكسر. وهذا عكسٌ إداريٌّ نادر لا مسارُ عملٍ
            //  يومي — يظهر «غير مبوَّب» ويُقرأ على حقيقته.
            //  ══ **يُطرح من الفرع الذي سُجّلت فيه الكلفة** (قرارُ المالك ٢٠٢٦-١٠-٠١، §4.ax) ══
            //  كان يُطرح كلُّه من فرع تسجيل المريض — فكلفةٌ قيّدها فرعٌ آخر تبقى عليه، ويُسحَب من التسجيل
            //  ما لم يُقيَّد فيه. فيُوزَّع الطرحُ على فروع قيود هذا القسم بنسبة ما قيّده كلٌّ منها (والأخيرُ يأخذ
            //  باقي التقريب)، وبلا قيودٍ مُفرَّعة يبقى فرعُ القسم ثمّ فرعُ التسجيل.
            const label = `سحب حالة ${caseType === "prosthetic" ? "أطراف" : caseType === "medical_support" ? "مساند" : "علاج طبيعي"}`;
            const byBranch = ((await tx.execute(sql`
              SELECT branch_id, SUM(amount)::int AS total FROM cost_entries
               WHERE case_id = ${row.id} AND branch_id IS NOT NULL
               GROUP BY branch_id HAVING SUM(amount) > 0 ORDER BY branch_id
            `)).rows ?? []) as { branch_id: number; total: number }[];
            const grand = byBranch.reduce((s, r) => s + Number(r.total), 0);
            if (byBranch.length === 0 || grand <= 0) {
              await tx.insert(costEntries).values({
                patientId, branchId: row.branchId ?? p.branchId, amount: -reduction, source: "case_retired", notes: label,
              });
            } else {
              let left = reduction;
              for (let i = 0; i < byBranch.length; i++) {
                const part = i === byBranch.length - 1
                  ? left : Math.round(reduction * Number(byBranch[i].total) / grand);
                left -= part;
                if (part === 0) continue;
                await tx.insert(costEntries).values({
                  patientId, branchId: Number(byBranch[i].branch_id), amount: -part, source: "case_retired", notes: label,
                });
              }
            }
          }
        }
      }

      await tx.delete(patientCases).where(eq(patientCases.id, row.id));

      const clear: any = caseType === "prosthetic"
        ? { isAmputee: false, amputationSite: null, prostheticType: null, siliconType: null, siliconSize: null, suspensionSystem: null, footType: null, footSize: null, kneeJointType: null }
        : caseType === "medical_support"
          ? { isMedicalSupport: false, supportType: null }
          : { isPhysiotherapy: false, diseaseType: null, injuries: null, injuryType: null, injuryArea: null, treatmentType: null };
      await tx.update(patients).set(clear).where(eq(patients.id, patientId));

      return { movedRows: rp.length + rv.length, disposed: verdict.scaffolding };
    });
  }

  // Merges a duplicate patient row into the original one (admin tool).
  // Every child record is re-pointed to the target, the type flags are
  // OR-merged, empty descriptive fields on the target are filled from the
  // source, costs are summed, and the duplicate row is deleted — all in one
  // transaction.
  async mergePatients(sourceId: number, targetId: number): Promise<{
    patient: Patient;
    moved: Record<string, number>;
  }> {
    if (sourceId === targetId) throw new Error("لا يمكن دمج الملف مع نفسه");
    const result = await db.transaction(async (tx) => {
      const [source] = await tx.select().from(patients).where(eq(patients.id, sourceId));
      const [target] = await tx.select().from(patients).where(eq(patients.id, targetId));
      if (!source || !target) throw new Error("أحد الملفين غير موجود");

      // ══ **ولا دمجَ مع ملفٍّ في السلّة** (ترحيل ٠٦٨) ═══════════════════
      // الدمجُ يحرّك الكلفَ والدفعاتِ والزياراتِ والحلقاتِ بين ملفّين ثمّ
      // يُغلق المصدر. وملفٌّ محذوفٌ طرفاً فيه يكسر المعنى في الاتجاهين:
      // مصدراً — يُسحب مالُ ملفٍّ أُخرج من النظام إلى ملفٍّ حيّ فيعود
      // الدَّينُ من الباب الخلفيّ بلا استعادةٍ ولا قرار؛ وهدفاً — تُسكب
      // بياناتٌ حيّة في ملفٍّ سيختفي، ويستعيده أحدٌ بعد أسبوعٍ فيجد فيه
      // ما لم يكن فيه يوم حُذف.
      //
      // **ولا استعادةً تلقائية**: الاستعادةُ قرارٌ يُتّخذ بابُه هو، ولا
      // تُنتزَع ضمناً من عمليةٍ أخرى.
      if (source.deletedAt || target.deletedAt) {
        throw new Error("أحد الملفين في المحذوفات — استعده أولاً ثم أعد الدمج");
      }
      //  **وكيلُ Opus** (ترحيل ١٩٩، §4.ha): وظائفُ الملفّين النشطة تُلغى في الحال (والعاملةُ يتركها عاملُها عند نبضته)، وخططُهما المنتظرة
      //  تقدُم — بوّابةُ المريض تتغيّر بالدمج. والقفلان بترتيب الرقم فلا جمود، **وقبل أيّ قفلٍ على صفّ مريض** (القراءتان فوق بلا قفل):
      //  مساراتُ الوكيل تأخذ القفلَ الاستشاريّ ثمّ `FOR KEY SHARE` على المريض، فالترتيبُ المعاكس جمود (كالسلّة — `softDeletePatient`).
      {
        const { onPatientGoneTx } = await import("./physio_agent/reconcile");
        for (const pid of [sourceId, targetId].sort((a, b) => a - b)) {
          await onPatientGoneTx(tx, pid, "patient_merged", { userId: null, name: "دمج الملفّات" });
        }
        //  §4.he (ترحيل ٢٠٢) — **مسوّدةُ معاينة المصدر تُغلق** (والقفلان الاستشاريّان أُخذا أعلاه قبل صفّها) — فلا تصطدم بمسوّدة الهدف المفتوحة
        //  (`uq_ped_open_patient`) حين تُنقل، والهدفُ يبقى على مسوّدته.
        await (await import("./physio_exam_drafts/store")).closeOpenDraftsTx(tx, sourceId, "patient_merged", { userId: null, name: "دمج الملفّات" });
      }

      // ══ **متابعتان حيّتان بلا حلقة لنفس الخدمة — يُرفض الدمج كلُّه** ═════
      //  الفهرسُ `uq_pef_active_legacy` فريدٌ على (مريض، خدمة) **للصفوف بلا
      //  حلقة وحدها**. فالتصادمُ الحقيقيُّ الوحيد أن يحمل الملفّان معاً
      //  متابعةً حيّةً **بلا حلقة** لنفس الخدمة — وحينها لا يُعرَف أيُّ
      //  القرارين هو قرارُ المريض، ولا مرساةَ جهازٍ تفرّق بينهما.
      //
      //  **والرفضُ قبل أوّل كتابة** — لا نصفُ دمج: المعاملةُ لم تلمس صفّاً
      //  بعد، فالردُّ يترك الملفّين كما وجدهما بالضبط.
      //
      //  ══ ولماذا لا يُغلق شيءٌ بدلاً من ذلك ══════════════════════════════
      //  كان الدمجُ يُغلق متابعةَ المصدر `closed_without_purchase` ويُلحق
      //  حدثاً بها — **وهذا اختلاقُ قرارٍ لم يقع**: «لم يشترِ» واقعةٌ قالها
      //  المريض، وتظهر في «تم الحسم» (§4.l) قرارَ شراءٍ حقيقياً يقرؤه
      //  الموظّفُ والتقارير. ودمجُ ملفّين إجراءٌ إداريّ لا يقول عن رغبة
      //  المريض شيئاً. **فلا تُغلَق متابعةٌ بسبب الدمج بعد اليوم إطلاقاً.**
      //
      //  **والحلقاتُ المختلفة تتعايش**: `uq_pef_active_episode` فريدٌ على
      //  `device_episode_id` وحده لا على المريض، فمتابعتان لحلقتين مختلفتين
      //  تبقيان حيّتين معاً بعد الدمج — تماماً كما صارت الحلقتان المفتوحتان
      //  واقعةً سليمة بعد رفع `uq_pde_case_open` (ترحيل ٠٧٣). وكذلك متابعةٌ
      //  بلا حلقة مع أخرى لها حلقة: الفهرسُ لا يرى الثانية أصلاً.
      const legacyClash = await tx.execute<{ service_type: string }>(sql`
        SELECT DISTINCT s.service_type FROM post_exam_followups s
         WHERE s.patient_id = ${sourceId}
           AND s.device_episode_id IS NULL
           AND s.status NOT IN (${sql.raw(TERMINAL_STATUS_SQL_LIST)})
           AND EXISTS (
             SELECT 1 FROM post_exam_followups t
              WHERE t.patient_id = ${targetId}
                AND t.service_type = s.service_type
                AND t.device_episode_id IS NULL
                AND t.status NOT IN (${sql.raw(TERMINAL_STATUS_SQL_LIST)})
           )
      `);
      const clashed = (legacyClash.rows ?? []).map((r) => String(r.service_type));
      if (clashed.length > 0) {
        const names = clashed
          .map((t) => SERVICE_TYPE_LABELS[t as keyof typeof SERVICE_TYPE_LABELS] ?? t)
          .join(" و");
        throw new Error(
          `لا يمكن الدمج: الملفّان يحملان معاً قراراً معلّقاً بعد المعاينة`
          + ` لنفس الخدمة (${names}) بلا ارتباطٍ بجهازٍ بعينه.`
          + ` احسم أحد القرارين من بطاقة المريض — «إتمام البيع» أو «لم يشترِ» —`
          + ` ثم أعد الدمج. ولم يتغيّر شيء في الملفّين.`,
        );
      }

      // ══ **خطّتا أقساطٍ نشطتان على القسم نفسه — يُرفض الدمج كلُّه** (ترحيل ١٤٢، §4.ea) ══
      //  الخطّةُ تتبع قسمَها (`case_id`)، والقسمُ يُطوى في قسم الهدف من نوعه أدناه — و`uq_installment_active_case`
      //  يقبل خطّةً نشطةً واحدة للقسم. فلا يُختار عن الموظّف أيُّ الجدولين جدولُ المريض: يُلغي المديرُ إحداهما ثمّ يُعاد الدمج.
      const planClash = await tx.execute<{ case_type: string }>(sql`
        SELECT DISTINCT sc.case_type FROM installment_plans sp
          JOIN patient_cases sc ON sc.id = sp.case_id
         WHERE sp.patient_id = ${sourceId} AND sp.status = 'active'
           AND EXISTS (
             SELECT 1 FROM installment_plans tp JOIN patient_cases tc ON tc.id = tp.case_id
              WHERE tp.patient_id = ${targetId} AND tp.status = 'active' AND tc.case_type = sc.case_type)
      `);
      if ((planClash.rows ?? []).length > 0) {
        throw new Error("لا يمكن الدمج: للملفّين خطّتا أقساطٍ نشطتان على القسم نفسه."
          + " ألغِ إحداهما من ملفّ المريض ثم أعد الدمج. ولم يتغيّر شيء في الملفّين.");
      }

      // ══ حلقتان مفتوحتان من النوع نفسه — لم تعد مانعةً للدمج (ترحيل ٠٧٣)
      // ═══════════════════════════════════════════════════════════════════
      // كانت هذه النقطة تردّ الدمج لمجرّد أن كلا الملفّين يحمل حلقةً مفتوحة
      // من النوع نفسه — حمايةً لفهرس `uq_pde_case_open` (شراءٌ مفتوحٌ واحد
      // لكل خيط) من الاصطدام لحظة نقل الحلقة. وذلك الفهرسُ **رُفع**: قرارُ
      // المالك أنّ أيّ عددٍ من عمليات الأجهزة المستقلّة لمريضٍ واحد صحيحٌ
      // الآن، فحلقتان مفتوحتان معاً على خيط الهدف بعد الدمج واقعةٌ سليمة لا
      // تصادماً يُمنَع. **وهويّةُ كلّ حلقةٍ تبقى محفوظةً بمعرّفها** كما كانت
      // دائماً (الحلقةُ تُنقَل بـ`id` ثابت، وتسلسلُها وحده يُعاد ترقيمه أدناه
      // كي لا يتصادم مع تسلسل الهدف) — لا دمجَ بين الحلقتين ولا إلغاءَ لأيٍّ
      // منهما.

      // Combine the two patients' per-case allocations. The per-case table
      // (patient_cases) references the source patient, and the source's
      // visits/payments point at ITS case rows — so before deleting the source
      // we fold each source case into the target: add its cost into the target's
      // same-type case (or create that case on the target carrying the
      // cost+details), then re-point the source's visits/payments from its case
      // to the target's. Finally drop the source's case rows so deleting the
      // source patient won't violate the FK. This PRESERVES the per-case cost
      // split (sum of case costs stays == the summed total_cost) instead of
      // losing the source's case costs. Without this the delete failed with
      // "violates foreign key constraint patient_cases_patient_id_fkey".
      const sourceCases = await tx.select().from(patientCases).where(eq(patientCases.patientId, sourceId));
      const targetCases = await tx.select().from(patientCases).where(eq(patientCases.patientId, targetId));
      // Which source case became which target case. Collected in the loop and
      // applied to the sealed exam table in ONE guarded pass afterwards, so the
      // door is opened once instead of on every iteration.
      const caseRemap: { from: number; to: number }[] = [];
      for (const sc of sourceCases) {
        let tc = targetCases.find((c) => c.caseType === sc.caseType);
        if (!tc) {
          const [created] = await tx.insert(patientCases).values({
            patientId: targetId, branchId: target.branchId, caseType: sc.caseType,
            cost: sc.cost || 0, details: sc.details ?? {}, costSource: sc.costSource ?? "auto",
            //  **والحالةُ تنتقل بحالتها** (§4.ar البند ٣): قسمٌ مغلقٌ في المصدر كان يُولَد نشطاً في الهدف
            //  (افتراضُ العمود) — فتحٌ صامتٌ بالدمج.
            status: sc.status ?? "active",
          }).returning();
          tc = created;
          targetCases.push(created);
        } else {
          // Summed cost stays human-owned if EITHER side was priced by a human.
          const mergedSource = tc.costSource === "manual" || sc.costSource === "manual" ? "manual" : "auto";
          //  **ونشطٌ + مغلق = نشط**: خدمةٌ جاريةٌ في المصدر لا تختفي بدمجها في قسمٍ مغلق — كانت المزامنةُ بعد
          //  الدمج تفتحه (وتفتح معه كلَّ مغلقٍ آخر)، وصارت لا تفتح شيئاً، فيُحفظ النشاطُ هنا صراحةً. ومغلقان يبقيان مغلقاً.
          const mergedStatus = tc.status === "closed" && sc.status === "closed" ? "closed" : "active";
          await tx.update(patientCases).set({ cost: (tc.cost || 0) + (sc.cost || 0), costSource: mergedSource, status: mergedStatus, updatedAt: new Date() }).where(eq(patientCases.id, tc.id));
        }
        await tx.update(visits).set({ caseId: tc.id }).where(eq(visits.caseId, sc.id));
        await tx.update(payments).set({ caseId: tc.id }).where(eq(payments.caseId, sc.id));
        //  والمبلغُ المعلَّق يشير إلى الحالة كذلك (ترحيل ٠٦٧) — فيُنقَل معها
        //  قبل حذف حالة المصدر، وإلّا سقط الدمجُ على مفتاحها.
        await tx.update(pendingServiceCharges).set({ caseId: tc.id, updatedAt: new Date() })
          .where(eq(pendingServiceCharges.caseId, sc.id));
        //  وخطّةُ الأقساط تتبع قسمَها (ترحيل ١٤٢) — وتصادمُ خطّتين نشطتين رُدّ قبل أوّل كتابة أعلاه.
        await tx.update(installmentPlans).set({ caseId: tc.id }).where(eq(installmentPlans.caseId, sc.id));

        // ── حلقات الأجهزة (migration 049) ────────────────────────────────
        // الحلقة تشير إلى الحالة، فحذف حالة المصدر أسفلُ يكسر مفتاحها ما لم
        // تُنقَل. وتُنقَل **بمعرّفها هي** — لا يتغيّر `id` إطلاقاً — فكل ما
        // يشير إليها (أوامر التصنيع، القيود، الدفعات، الزيارات، ومعاينتها
        // بلقطة الرقم) يبقى صحيحاً بلا لمسة واحدة.
        //
        // والتسلسل يُعاد ترقيمه: خيط الهدف قد يحمل «#١» بالفعل، وفهرس
        // `uq_pde_case_seq` يرفض ثانياً. فتُستأنف الأرقام بعد أقصى ما في
        // الهدف، **بترتيب المصدر القديم** — فيبقى تاريخ المريض مقروءاً على
        // ترتيبه لا مبعثراً.
        const srcEpisodes = await tx.select().from(patientDeviceEpisodes)
          .where(eq(patientDeviceEpisodes.caseId, sc.id))
          .orderBy(patientDeviceEpisodes.sequenceNumber, patientDeviceEpisodes.id);
        if (srcEpisodes.length > 0) {
          const [maxRow] = await tx.select({ maxSeq: sql<number>`COALESCE(MAX(${patientDeviceEpisodes.sequenceNumber}), 0)` })
            .from(patientDeviceEpisodes).where(eq(patientDeviceEpisodes.caseId, tc.id));
          let next = Number(maxRow?.maxSeq ?? 0);
          for (const ep of srcEpisodes) {
            next += 1;
            await tx.update(patientDeviceEpisodes)
              .set({ patientId: targetId, caseId: tc.id, sequenceNumber: next, updatedAt: new Date() })
              .where(eq(patientDeviceEpisodes.id, ep.id));
          }
        }
        caseRemap.push({ from: sc.id, to: tc.id });
      }

      // ── متابعةُ ما بعد المعاينة (ترحيل ٠٥٣) ──────────────────────────────
      // تشير إلى الحالة، فتُرمَّم مثل الزيارات والدفعات قبل حذف حالة المصدر.
      //
      // **والتصادمُ الحقيقيُّ رُدّ قبل أوّل كتابة** (الحارسُ أعلاه): متابعتان
      // حيّتان **بلا حلقة** لنفس الخدمة تُسقطان الدمجَ كلَّه برسالةٍ صريحة.
      // وما عداهما يتعايش، فلا يُغلَق صفٌّ واحد بسبب الدمج.
      for (const { from, to } of caseRemap) {
        await tx.execute(sql`
          UPDATE post_exam_followups SET case_id = ${to} WHERE case_id = ${from}
        `);
        //  دفترُ الكلف يشير إلى الحالة منذ ترحيل ٠٥٦، فيُرمَّم معها —
        //  **وقبل** حذف حالات المصدر أدناه، وإلّا أفرغه `ON DELETE SET NULL`
        //  فضاع قسمُ مالٍ مبوَّبٍ صحيحاً بلا سبب.
        await tx.execute(sql`
          UPDATE cost_entries SET case_id = ${to}
           WHERE case_id = ${from} AND patient_id = ${sourceId}
        `);
        //  طلبُ الاسترجاع يتبع حالتَه (ترحيل ١٩١، §4.fz) — بلا مفتاحٍ أجنبيّ، فيُرمَّم صراحةً.
        await tx.execute(sql`
          UPDATE patient_refund_requests SET case_id = ${to}
           WHERE case_id = ${from} AND patient_id = ${sourceId}
        `);
        //  وموعدُ المريض (ترحيل ٢٢٤) يتبع قسمَه — قبل حذف قسم المصدر، وإلّا أفرغه `ON DELETE SET NULL`.
        await tx.execute(sql`
          UPDATE patient_appointments SET case_id = ${to}
           WHERE case_id = ${from} AND patient_id = ${sourceId}
        `);
      }
      //  **ولا إغلاقَ هنا**: التصادمُ الحقيقيُّ الوحيد رُدّ قبل أوّل كتابة
      //  أعلاه، وما بقي يتعايش. فالمتابعاتُ تُنقَل بحالتها كما هي.
      await tx.execute(sql`
        UPDATE post_exam_followups SET patient_id = ${targetId} WHERE patient_id = ${sourceId}
      `);
      await tx.execute(sql`
        UPDATE post_exam_followup_events SET patient_id = ${targetId} WHERE patient_id = ${sourceId}
      `);
      await tx.execute(sql`
        UPDATE price_change_requests SET patient_id = ${targetId} WHERE patient_id = ${sourceId}
      `);

      // ── إتاحةُ الفروع الإضافية (ترحيل ٠٨٠) ───────────────────────────────
      //  **اتّحادٌ لا استبدال**: مَن كان يرى أحدَ الملفّين يرى الباقي — فلا
      //  يفقد فرعٌ ملفّاً مُنح رؤيتَه صراحةً لمجرّد أنّ الإدارة دمجت ملفّين.
      //
      //  وتصادمان مشروعان يُسقطان الدمجَ لو نُقلت الصفوفُ كما هي:
      //   ① `uq_pba_patient_branch` — الفرعُ نفسُه مُتاحٌ للملفّين معاً.
      //   ② **فرعُ تسجيل الهدف** — إتاحتُه له لا معنى لها، والخادمُ يرفضها
      //      أصلاً عند المنح، فلا تُخلَق من بابٍ خلفيّ هنا.
      //  فيُحذف المكرَّرُ والزائدُ من صفوف المصدر **قبل** النقل، ويبقى الباقي.
      await tx.execute(sql`
        DELETE FROM patient_branch_access s
         WHERE s.patient_id = ${sourceId}
           AND (
             s.branch_id = (SELECT branch_id FROM patients WHERE id = ${targetId})
             OR EXISTS (
               SELECT 1 FROM patient_branch_access t
                WHERE t.patient_id = ${targetId} AND t.branch_id = s.branch_id
             )
           )
      `);
      await tx.execute(sql`
        UPDATE patient_branch_access SET patient_id = ${targetId} WHERE patient_id = ${sourceId}
      `);
      // ── سجلُّ التصحيح الإداريّ (ترحيل ٠٦٤) ───────────────────────────────
      //  **repoint بلا تصادمٍ ممكن**: فهرسُ التفرّد عليه على `followup_id`
      //  لا على المريض، والمتابعاتُ نفسُها انتقلت للتوّ بمعرّفاتها. فسجلُّ
      //  «صُحّحت هذه العملية» يتبع صاحبَه ولا يشير إلى ملفٍّ اندمج ثم اختفى.
      await tx.execute(sql`
        UPDATE administrative_operation_reversals
           SET patient_id = ${targetId} WHERE patient_id = ${sourceId}
      `);

      // ── طلباتُ الخصم والتبرّع (ترحيل ٠٥٨) ────────────────────────────────
      // **وتصادمٌ مشروعٌ واحد**: `uq_sdr_one_pending` معلَّقٌ واحدٌ لكل
      // (مريض، قسم، مرجع)، وكلا الملفّين قد يحمل واحداً للقسم نفسه. فإعادةُ
      // التوجيه وحدها كانت ستنتهك الفهرس وتُسقط الدمج — نفس علّة
      // `post_exam_followups` و`medical_review_requests` حرفياً.
      //
      // فطلبُ المصدر المعلَّق **يُلغى قبل نقله**: ينتقل محفوظاً كتاريخٍ كامل،
      // والمعلَّق يبقى واحداً. و`decided_by` تبقى فارغة عمداً — الإلغاء
      // إداريٌّ لا قرارَ معتمِدٍ فيه، والنصُّ يقولها كي لا يُقرأ بعد سنةٍ
      // كأنّ أحداً رفضه.
      //
      // **ولا مالَ يتحرّك**: الطلبُ المعلَّق لم يكن له أثرٌ ماليٌّ أصلاً.
      await tx.execute(sql`
        UPDATE service_discount_requests s
           SET status = 'cancelled', decided_at = NOW(),
               decision_note = 'أُلغي تلقائياً عند دمج الملفّين — الطلب المعلَّق على الملفّ الباقي هو الحيّ'
         WHERE s.patient_id = ${sourceId} AND s.status = 'pending'
           AND EXISTS (
             SELECT 1 FROM service_discount_requests t
              WHERE t.patient_id = ${targetId} AND t.status = 'pending'
                AND t.department = s.department
                AND COALESCE(t.context_ref, '') = COALESCE(s.context_ref, '')
           )
      `);
      await tx.execute(sql`
        UPDATE service_discount_requests SET patient_id = ${targetId} WHERE patient_id = ${sourceId}
      `);

      // ── مراجعةُ الطبيب للأطراف والمساند (ترحيل ٠٥٥) ──────────────────────
      // تشير إلى الحالة، فتُرمَّم مثل الزيارات والدفعات قبل حذف حالة المصدر.
      //
      // **ومراسي الحدث الثلاث لا تحتاج لمسة**: الحلقة وأمرُ التصنيع والزيارة
      // كلٌّ منها يُنقَل بمعرّفه هو فلا يتغيّر الرقم — فلا يمكن أن تتصادم
      // فهارسُ التفرّد الثلاثة المبنيّة عليها عند الدمج.
      //
      // **ويبقى تصادمٌ واحدٌ مشروع**: `uq_mrr_pending_bare` يسمح بطلبٍ معلَّقٍ
      // واحدٍ بلا مرساة لكلّ (مريض، اختصاص)، وكلا الملفّين قد يحمل واحداً
      // للاختصاص نفسه. فإعادةُ التوجيه وحدها كانت ستنتهك الفهرس وتُسقط الدمج
      // — نفس علّة `post_exam_followups` و`patient_contacts` حرفياً. فطلبُ
      // المصدر **يُعاد إلى الاستقبال قبل نقله**: ينتقل محفوظاً كتاريخٍ كامل،
      // والمعلَّق يبقى واحداً.
      //
      // و`decided_by` تبقى فارغة عمداً: الإغلاق إداريٌّ لا قرارَ طبيبٍ فيه،
      // ونصُّ الملاحظة يقولها صراحةً كي لا يُقرأ بعد سنةٍ كأنّ طبيباً ردّه.
      for (const { from, to } of caseRemap) {
        // مقيَّدٌ بـ `patient_id` للمصدر كالمعاينة: صفٌّ غيرُ متّسق تاريخياً
        // (طلبُ مريضٍ ثالث يحمل هذه الحالة) لا يُنقَل صامتاً إلى الهدف.
        await tx.execute(sql`
          UPDATE medical_review_requests SET case_id = ${to}, updated_at = NOW()
           WHERE case_id = ${from} AND patient_id = ${sourceId}
        `);
      }
      await tx.execute(sql`
        UPDATE medical_review_requests s
           SET status = 'returned', decision = 'return_to_reception', decided_at = NOW(),
               doctor_note = 'أُعيد تلقائياً عند دمج الملفّين — الطلب المعلَّق على الملفّ الباقي هو الحيّ',
               updated_at = NOW()
         WHERE s.patient_id = ${sourceId}
           AND s.status = 'pending'
           AND s.device_episode_id IS NULL AND s.work_order_id IS NULL AND s.visit_id IS NULL
           AND EXISTS (
             SELECT 1 FROM medical_review_requests t
              WHERE t.patient_id = ${targetId}
                AND t.service_type = s.service_type
                AND t.status = 'pending'
                AND t.device_episode_id IS NULL AND t.work_order_id IS NULL AND t.visit_id IS NULL
           )
      `);
      await tx.execute(sql`
        UPDATE medical_review_requests
           SET patient_id = ${targetId}, updated_at = NOW()
         WHERE patient_id = ${sourceId}
      `);

      // Medical exams are the THIRD table pointing at patient_cases.id — the
      // other two (visits, payments) are re-pointed just above, and this one
      // was missed, so merging a patient who had ever been examined failed on
      // the FK when the source's case rows were deleted below.
      //
      // This is an ADMINISTRATIVE re-point, not a clinical edit: one human had
      // two files, and the exam must follow them. Not a single clinical value
      // is touched — diagnosis, prescription, doctor, signature, version and
      // notes all stay byte-identical, and NO revision is written because the
      // doctor's words did not change. `reviseExam` is deliberately not used.
      //
      // The table is sealed, so the audited door is opened around these two
      // statements ONLY and shut immediately after — the rest of the merge
      // stays under the seal.
      if (caseRemap.length > 0) {
        await tx.execute(sql`SET LOCAL app.allow_exam_edit = 'on'`);
        for (const { from, to } of caseRemap) {
          // BOTH conditions, not just the case id. A source case id *should*
          // only ever appear on the source patient's exams — but "should" is
          // not a constraint, and a historically inconsistent row (an exam
          // carrying another patient's id next to this case) would otherwise
          // be silently re-pointed onto the target, moving a third person's
          // clinical record.
          //
          // Refusing to touch it is the safe half; the loud half follows on
          // its own: the source case rows are deleted a few lines below, and
          // that inconsistent exam still references one — so the FK aborts the
          // merge and the whole transaction rolls back. A visible failure that
          // surfaces the bad data beats a quiet edit that hides it.
          await tx.update(medicalExams)
            .set({ caseId: to })
            .where(and(eq(medicalExams.caseId, from), eq(medicalExams.patientId, sourceId)));
        }
        await tx.execute(sql`SET LOCAL app.allow_exam_edit = 'off'`);
      }

      if (sourceCases.length > 0) {
        await tx.delete(patientCases).where(eq(patientCases.patientId, sourceId));
      }

      const moved: Record<string, number> = {};
      const repoint = async (label: string, table: any, column: any) => {
        const rows = await tx.update(table)
          .set({ patientId: targetId })
          .where(eq(column, sourceId))
          .returning();
        moved[label] = rows.length;
        return rows as any[];
      };
      await repoint("visits", visits, visits.patientId);
      //  **ومعرّفاتُ الدفعات المنقولة تُحفَظ**: وسمُ `plan_credited` عليها
      //  يصف خطةَ المصدر، وتلك تُسقَط مع صفّه — فيُحسَم مصيرُه بعد تحديث
      //  الهدف أدناه (`carryPhysioPlanOnMergeTx`). وصفوفُ الهدف نفسِه لا
      //  تُمَسّ، فالشرطُ على هذه المعرّفات بأعيانها.
      const movedPaymentIds = (await repoint("payments", payments, payments.patientId))
        .map((r: any) => Number(r?.id))
        .filter((n: number) => Number.isInteger(n) && n > 0);
      await repoint("documents", documents, documents.patientId);
      //  §4.im — مرفقاتُ المعاينة تتبع مستنداتِها إلى الملفّ الباقي.
      await repoint("physioExamAttachments", physioExamAttachments, physioExamAttachments.patientId);
      await repoint("invoices", invoices, invoices.patientId);
      await repoint("installmentPlans", installmentPlans, installmentPlans.patientId);
      await repoint("followUpCalls", followUpCalls, followUpCalls.patientId);
      await repoint("workOrders", prostheticWorkOrders, prostheticWorkOrders.patientId);
      await repoint("treatmentPlans", treatmentPlans, treatmentPlans.patientId);
      await repoint("physioPlans", physioPlans, physioPlans.patientId);
      await repoint("physioPlanSessions", physioPlanSessions, physioPlanSessions.patientId);
      //  §4.hc (ترحيل ٢٠١) — إسنادُ الأجزاء وبدائلُها وأجزاءُ الجلسات تتبع الخطّةَ والجلسةَ لا المريض (لا `patient_id` فيها) — لا شيءَ يُعاد توجيهُه.
      //  نسخُ خطط Opus (ترحيل ٢٠٠) تتبع خطّتَها ومريضَها — والقادحُ يسمح بتغيير `patient_id` وحده.
      await repoint("physioPlanVersions", physioPlanVersions, physioPlanVersions.patientId);
      await repoint("physioPlanSuggestions", physioPlanSuggestions, physioPlanSuggestions.patientId);
      await repoint("physioAssessments", physioAssessments, physioAssessments.patientId);
      await repoint("surveyResponses", surveyResponses, surveyResponses.patientId);
      await repoint("journalLines", journalLines, journalLines.patientId);
      // Ledger entries follow their patient: dated history is preserved, and
      // the summed total_cost below stays equal to the summed entries.
      await repoint("costEntries", costEntries, costEntries.patientId);

      // The clinical record follows the human. Sealed table, so the same
      // narrow door — opened around this one statement and shut again.
      // Covers exams whose `case_id` is NULL too: they simply change owner,
      // and no case link is invented for them.
      // `medical_exam_addenda` and `medical_exam_revisions` are keyed on
      // `exam_id`, which does not change, so they stay attached with nothing
      // copied or recreated.
      await tx.execute(sql`SET LOCAL app.allow_exam_edit = 'on'`);
      await repoint("medicalExams", medicalExams, medicalExams.patientId);
      await tx.execute(sql`SET LOCAL app.allow_exam_edit = 'off'`);
      //  وشاهدةُ الإلغاء (ترحيل ٠٦١) تتبع معاينتَها: `exam_id` لا يتغيّر،
      //  فيبقى الربطُ سليماً — لكنّ `patient_id` عليها يجب أن يتبع صاحبَه،
      //  وإلّا صار الصفُّ يشير إلى ملفٍّ اندمج ثم اختفى.
      await repoint("medicalExamCancellations", medicalExamCancellations,
        medicalExamCancellations.patientId);
      //  وطلباتُ اعتماد العلامة الحمراء (ترحيل ١٩٨، §4.gz) تتبع معاينتَها: `exam_id` لا يتغيّر، و`patient_id` يتبع صاحبَه.
      await repoint("physioExamRedFlagReviews", physioExamRedFlagReviews, physioExamRedFlagReviews.patientId);
      //  ووظائفُ Opus (ترحيل ١٩٩، §4.ha) تتبع معاينتَها وصاحبَها — ولا نشطةَ بينها بعد الإلغاء أعلاه، فلا يصطدم فهرسُ «وظيفةٌ نشطةٌ واحدة».
      await repoint("physioAgentJobs", physioAgentJobs, physioAgentJobs.patientId);
      //  ومسوّداتُ المعاينة (ترحيل ٢٠٢، §4.he) تتبع صاحبَها — ومسوّدةُ المصدر المفتوحة أُغلقت أعلاه.
      await repoint("physioExamDrafts", physioExamDrafts, physioExamDrafts.patientId);
      //  وطلباتُ استعمال Bionic AI (ترحيل ٢٠٤، §4.hf) تتبع صاحبَها تاريخاً — والمعلَّقُ منها سقط أعلاه (`onPatientGoneTx`).
      await repoint("physioAiAccessRequests", physioAiAccessRequests, physioAiAccessRequests.patientId);
      //  بوابةُ المريض (ترحيل ٢٢٤): المواعيدُ والصندوقُ تتبع صاحبَها، **وأجهزةُ المصدر تخرج** (يدخل من جديد بكود الملفّ المدموج)
      //  وكودُه يُحذف — للهدف كودُه.
      //  تذكيراتُ المواعيد (§4.iu — مراجعة): الدمجُ يبدّل القواعدَ التي يرثها موعدٌ قادم (موعدُ المصدر يرث إعدادَ الهدف، وموعدُ الهدف
      //  قد يأخذ إعدادَ المصدر) فيُعاد تسليحُها بعده قاعدةً قاعدة — الجديدةُ «الآن» فلا يصل بعد الدمج تذكيرٌ فاتت لحظتُه قبله.
      const reminderNow = portalNow();
      const reminderArming = await armingStatesTx(tx as any, sql`a.patient_id IN (${sourceId}, ${targetId})`, reminderNow);
      await repoint("patientAppointments", patientAppointments, patientAppointments.patientId);
      await repoint("patientInbox", patientInbox, patientInbox.patientId);
      //  إعدادُ تذكير المواعيد (ترحيل ٢٣٧، §4.iu): للهدف إعدادُه إن كان، وإلّا يأخذ إعدادَ المصدر — ثمّ يُحذف صفُّ المصدر.
      await tx.execute(sql`
        INSERT INTO patient_reminder_settings (patient_id, enabled, rules, updated_by, updated_by_name, updated_at)
        SELECT ${targetId}, enabled, rules, updated_by, updated_by_name, updated_at FROM patient_reminder_settings WHERE patient_id = ${sourceId}
        ON CONFLICT (patient_id) DO NOTHING
      `);
      await tx.execute(sql`DELETE FROM patient_reminder_settings WHERE patient_id = ${sourceId}`);
      await rearmAppointmentsTx(tx as any, reminderArming, reminderNow);
      await tx.execute(sql`
        DELETE FROM patient_push_subscriptions
         WHERE device_id IN (SELECT id FROM patient_portal_devices WHERE patient_id = ${sourceId})
      `);
      await tx.execute(sql`DELETE FROM patient_portal_devices WHERE patient_id = ${sourceId}`);
      await tx.execute(sql`DELETE FROM patient_portal_access WHERE patient_id = ${sourceId}`);

      // ── Event log (migration 044) ────────────────────────────────────────
      // Repointing patient_id alone is NOT enough, for two independent reasons.
      //
      // 1. The rows are sealed. `patient_events` refuses UPDATE unless the
      //    audited door is open, so the repoint must open it explicitly — and
      //    close it again straight after, so the rest of this transaction
      //    stays under the seal.
      // 2. `dedupe_key` is unique PER PATIENT, not globally. Both files can
      //    therefore legitimately hold the same key, and moving the source's
      //    rows onto the target would violate `uq_patient_events_dedupe` and
      //    abort the whole merge. The source copy is by definition the
      //    duplicate of an event the target already recorded, so its KEY is
      //    cleared — never the row: the narrative survives in full, only its
      //    idempotency marker (whose job is done) is dropped.
      await tx.execute(sql`SET LOCAL app.allow_event_edit = 'on'`);
      await tx.execute(sql`
        UPDATE patient_events s
           SET dedupe_key = NULL
         WHERE s.patient_id = ${sourceId}
           AND s.dedupe_key IS NOT NULL
           AND EXISTS (
             SELECT 1 FROM patient_events t
              WHERE t.patient_id = ${targetId}
                AND t.dedupe_key = s.dedupe_key
           )
      `);
      await repoint("patientEvents", patientEvents, patientEvents.patientId);
      await tx.execute(sql`SET LOCAL app.allow_event_edit = 'off'`);

      // ── هوية التواصل (migration 047) ─────────────────────────────────────
      // التذاكر تتبع المريض بلا تعقيد: بصمتها فريدة عالمياً فلا تتصادم.
      await repoint("patientLinkTokens", patientLinkTokens, patientLinkTokens.patientId);
      await repoint("patientNotificationDeliveries", patientNotificationDeliveries, patientNotificationDeliveries.patientId);
      //  ══ المبالغُ المعلَّقة (ترحيل ٠٦٧) — **تتبع صاحبَها** ═══════════════
      //  الصفُّ يقول «هذه العمليةُ لهذا المريض وينتظر مبلغُها اعتماداً».
      //  فبقاؤه مشيراً إلى ملفٍّ اندمج ثمّ اختفى يجعله يتيماً في الطابور،
      //  وحذفُه يمحو مبلغاً ينتظره الطبيبُ فعلاً. فيُعاد توجيهُه — ومعه
      //  رحلتُه، فلا يُقرأ صفٌّ بلا سببِ إعادته.
      //
      //  **و`case_id` يُعالَج بعد طيّ الحالات أدناه** — بالخريطة نفسها التي
      //  تُعيد توجيه بقيّة أبناء الحالة، فلا يشير إلى حالةٍ حُذفت.
      await repoint("pendingServiceCharges", pendingServiceCharges, pendingServiceCharges.patientId);
      await repoint("pendingServiceChargeEvents", pendingServiceChargeEvents, pendingServiceChargeEvents.patientId);

      // ── طلباتُ تصحيح الدفعات (ترحيل ٠٧١) ─────────────────────────────────
      // اللقطةُ (`before_snapshot`) تحمل `patient_id` **لحظةَ الطلب**، والدمجُ
      // يغيّر تلك الهويّة فعلياً. فطلبٌ معلَّقٌ يبقى فعّالاً بعد الدمج إمّا
      // يُعتمَد على سياقٍ لم يعد صحيحاً، أو (والأخطر) يحبس الدفعةَ إلى الأبد:
      // `uq_fcr_one_pending_per_target` تمنع طلباً ثانياً على `targetId` نفسِه
      // ما دام هذا معلَّقاً، وهو لن يُعتمَد أبداً (فحصُ التقادم في
      // `approveCorrection` سيرفضه فور تغيّر `patient_id` عن اللقطة). فيُغلَق
      // **دائماً وبلا شرطِ تصادم** — لا معتمِدَ بشرياً هنا: `decided_by`/
      // `decided_by_name` تبقيان فارغتين، والنصُّ يقول «تلقائياً» صراحةً.
      // **ولا مالَ يتحرّك ولا `applied_at` يُكتب** — الطلبُ لم يُطبَّق قط.
      const mergeClosedFcr = await tx.execute(sql`
        UPDATE financial_correction_requests
           SET status = 'rejected', decided_at = NOW(),
               decision_note = 'أُغلق طلب التصحيح تلقائياً بسبب دمج ملف المريض'
         WHERE patient_id = ${sourceId} AND status = 'pending'
        RETURNING id, target_type, action, requested_by, branch_id, before_snapshot, requested_patch, decision_note
      `);
      //  **وطالبُ كلّ طلبٍ أُغلق يُبلَّغ** (`payment_correction_decided` — تحقّقُ الفرع ٢٠٢٦-١١-٢٩): كان الإغلاقُ هنا صامتاً فلا يعرف الموظّفُ
      //  إلّا من «طلباتي». في معاملة الدمج نفسِها (دمجٌ ارتدّ لا يترك تنبيهاً)، والرابطُ إلى الملفّ الباقي.
      //  **وطلبُ تعديل تكلفة القسم كذلك** (§4.hh التكملة ٣) — بنصّه («لتعديل تكلفة قسم») وقبل ← بعد من المصدر الواحد.
      for (const r of (mergeClosedFcr.rows ?? []) as any[]) {
        if ((r.target_type !== "payment" && r.target_type !== "case_cost") || r.requested_by == null) continue;
        await notifyPaymentCorrectionDecided(tx as any, {
          requesterUserId: Number(r.requested_by), approved: false, requestId: Number(r.id),
          patientId: targetId, branchId: r.branch_id == null ? null : Number(r.branch_id),
          kind: r.action === "delete" ? "حذف" : "تعديل",
          changes: correctionChangeLines(r.target_type, String(r.action), r.before_snapshot, r.requested_patch),
          note: r.decision_note ?? null,
          subject: r.target_type === "case_cost" ? "case_cost" : "payment",
        });
      }
      // **والتاريخُ كلُّه يتبع صاحبَه** — بما فيه ما اعتُمد أو رُفض بشرياً من
      // قبل. `target_id` (لقطةُ رقم الدفعة، بلا مفتاح أجنبي — درسُ
      // `payments.visitId` نفسُه) لا يتغيّر: الدفعةُ نفسُها تحتفظ بمعرّفها
      // عبر `repoint("payments", ...)` أعلاه، فيبقى الربطُ صحيحاً بلا لمسة.
      await repoint("financialCorrectionRequests", financialCorrectionRequests,
        financialCorrectionRequests.patientId);
      //  أوامرُ المشرف العام (§4.kk) — المعلَّقُ على الملفّ المدموج يُرفض تلقائياً (مسارُه يقصد ملفّاً زال)، والمنفَّذُ الآن (`executing` — وقد يكون
      //  طلبَ هذا الدمج نفسِه) يبقى لمَن ينفّذه، والتاريخُ كلُّه يتبع صاحبَه.
      await tx.execute(sql`
        UPDATE supervisor_action_requests
           SET status = 'rejected', decided_at = NOW(), decision_note = 'أُغلق الطلب تلقائياً بسبب دمج ملف المريض'
         WHERE patient_id = ${sourceId} AND status = 'pending'
      `);
      await repoint("supervisorActionRequests", supervisorActionRequests, supervisorActionRequests.patientId);
      //  طلباتُ الاسترجاع (§4.fz) — المعلَّقُ منها يُرفض تلقائياً (حدُّه صافي مدفوع ملفٍّ تغيّر)، والتاريخُ كلُّه يتبع صاحبَه.
      await tx.execute(sql`
        UPDATE patient_refund_requests
           SET status = 'rejected', decided_at = NOW(),
               decision_note = 'أُغلق طلب الاسترجاع تلقائياً بسبب دمج ملف المريض — يُقدَّم من جديد على الملف المدموج'
         WHERE patient_id = ${sourceId} AND status = 'pending'
      `);
      await repoint("patientRefundRequests", patientRefundRequests, patientRefundRequests.patientId);

      // أمّا جهات الاتصال فلها تصادم مشروع: الحساب نفسه مرتبطٌ ونشِط على
      // الملفّين. إعادة التوجيه وحدها كانت ستنتهك `uq_patient_contacts_active`
      // وتُسقط الدمج. المعالجة في وحدة التواصل حيث تُعرَف قيود الجدول:
      // جهة المصدر تُختَم قبل نقلها — تُنقل محفوظة كتاريخ، والنشِط يبقى واحداً.
      await mergeContactsInto(tx, sourceId, targetId);

      // Merge the patient row itself: flags OR, costs summed, and any
      // descriptive field that is empty on the target gets the source's value.
      const fillable = [
        "phone", "address", "referralNotes", "weight", "height", "injuryCause",
        "injuryDate", "patientClassification", "generalNotes", "amputationSite",
        "prostheticType", "siliconType", "siliconSize", "suspensionSystem",
        "footType", "footSize", "kneeJointType", "diseaseType", "injuryType",
        "injuryArea", "injuries", "treatmentType", "supportType", "injurySide",
      ] as const;
      const patch: any = {
        isAmputee: Boolean(target.isAmputee || source.isAmputee),
        isPhysiotherapy: Boolean(target.isPhysiotherapy || source.isPhysiotherapy),
        isMedicalSupport: Boolean(target.isMedicalSupport || source.isMedicalSupport),
        totalCost: (target.totalCost || 0) + (source.totalCost || 0),
      };
      // Arabic labels for the detail fields, used when preserving a conflicting
      // source value below.
      const fieldLabels: Record<string, string> = {
        phone: "الهاتف", address: "العنوان", weight: "الوزن", height: "الطول",
        injuryCause: "سبب الإصابة", injuryDate: "تاريخ الإصابة",
        amputationSite: "موقع البتر", prostheticType: "نوع الطرف",
        siliconType: "نوع السيليكون", siliconSize: "قياس السيليكون",
        suspensionSystem: "نظام التعليق", footType: "نوع القدم",
        footSize: "قياس الحذاء", kneeJointType: "نوع مفصل الركبة",
        diseaseType: "التشخيص", injuryType: "نوع الإصابة", injuryArea: "منطقة الإصابة",
        injuries: "الإصابات", treatmentType: "نوع العلاج", supportType: "نوع المسند",
        injurySide: "الجهة",
      };
      // Any source value that would otherwise be dropped (target already has a
      // DIFFERENT value) is preserved into notes so a merge NEVER silently
      // loses details a staff member entered.
      const preserved: string[] = [];
      for (const f of fillable) {
        const tv = (target as any)[f];
        const sv = (source as any)[f];
        const tEmpty = tv === null || tv === undefined || tv === "";
        if (tEmpty && sv) {
          patch[f] = sv; // union: fill the gap from the source
        } else if (!tEmpty && sv && String(tv) !== String(sv) && f !== "generalNotes") {
          preserved.push(`${fieldLabels[f] ?? f}: ${sv}`);
        }
      }
      if (preserved.length > 0) {
        //  طلبُ المالك ٢٠٢٦-١٢-٠٤ — **اسمُ المريض بجانب رمزه** حيث يُذكر (كان رقمَ الصفّ وحده).
        const srcLabel = [(source as any).name, (source as any).patientCode ? `(${(source as any).patientCode})` : null].filter(Boolean).join(" ") || `#${sourceId}`;
        const stamp = `— من الملف المدموج «${srcLabel}»: ${preserved.join("، ")}`;
        patch.generalNotes = target.generalNotes ? `${target.generalNotes}\n${stamp}` : stamp;
      }
      // The derived phone columns are NOT in `fillable` on purpose: copying
      // them field-by-field could leave the target carrying its OWN raw phone
      // next to the SOURCE's normalized one — a silently wrong pairing. They
      // are re-derived from whatever `phone` the merge settled on instead, so
      // the four columns always describe the same number.
      // (Merge precedence itself is unchanged: a target that already has a
      // phone keeps it, and the source's different number is still preserved
      // into `generalNotes` by the loop above.)
      if (patch.phone !== undefined) {
        const n = normalizePhone(patch.phone, source.phoneCountry || target.phoneCountry || DEFAULT_PHONE_COUNTRY);
        patch.phone = n.raw || null;
        patch.phoneE164 = n.e164;
        patch.phoneCountry = n.country;
        patch.phoneStatus = n.status;
      }
      // الهوية العلنية: الهدف يحتفظ برمزه، ورمزُ المصدر يصير اسماً بديلاً
      // له (مع أسماء المصدر البديلة إن كان قد دُمج فيه ملفٌّ قبلاً). فورقةٌ
      // بيد المريض أو رسالةٌ في تلغرام تحمل الرمز القديم تبقى تدلّ عليه.
      // **قبل حذف صفّ المصدر** — منه يُقرأ الرمز. وداخل المعاملة نفسها:
      // إمّا يحلّ الرمزان معاً وإمّا لا يتغيّر شيء.
      await aliasCodesOnMerge(tx as any, sourceId, targetId);

      const [patient] = await tx.update(patients)
        .set(patch)
        .where(eq(patients.id, targetId))
        .returning();

      //  **وخطةُ الجلسات بعد الرقعة لا قبلها**: `adjustPhysioPlanForGift`
      //  تكتب `treatment_type` من نصّ الخطة، والرقعةُ أعلاه قد تكتبه من
      //  المصدر — فالترتيبُ يجعل نصَّ الخطة المجموعة هو الأخير.
      await this.carryPhysioPlanOnMergeTx(tx, sourceId, targetId, movedPaymentIds);

      //  ══ **الرقمُ المشترك يتبع الدمج** (§4.ef) ══ مَن سُجّل برقمٍ مشترك مع المصدر صار مشتركاً مع الهدف — وإلّا أسقط حذفُ المصدر
      //  الربطَ (`ON DELETE SET NULL`). والهدفُ نفسُه إن كان مشتركاً مع المصدر فهما الآن ملفٌّ واحد: لا اشتراكَ مع نفسه.
      await tx.update(patients).set({ phoneSharedWithPatientId: targetId })
        .where(eq(patients.phoneSharedWithPatientId, sourceId));
      await tx.update(patients).set({ phoneSharedWithPatientId: null, phoneSharedRelation: null })
        .where(and(eq(patients.id, targetId), eq(patients.phoneSharedWithPatientId, targetId)));

      await tx.delete(patients).where(eq(patients.id, sourceId));
      return { patient, moved };
    });
    // Rebuild the target's cases from the merged data — add any case type the
    // source brought in, re-attribute the moved visits/payments to the target's
    // cases, and apply the cost floor. Runs AFTER commit so syncPatientCases
    // (pooled connection) sees the merged rows. Never fails the merge itself.
    try { await this.syncPatientCases(targetId); } catch (e) { console.error("[mergePatients] case sync failed:", e); }
    return result;
  }

  // ══ **`transferPatientToBranch` أُزيل** (ترحيل ٠٨٠) ════════════════════
  //  كان يعيد كتابة `patients.branch_id` و`visits.branch_id` و
  //  `payments.branch_id` و`patient_cases.branch_id` **كلَّها**. فمريضٌ دفع
  //  في كربلاء ثمّ جاء ذي قار كان مالُه يُنزَع من حسابات كربلاء بأثرٍ رجعيّ
  //  ويُنسَب إلى فرعٍ لم يقبضه.
  //
  //  **وأُزيل ولم يتقاعد**: البابُ الذي يناديه تقاعد ٤٠٩ (فيقرأ عميلٌ قديم
  //  سبباً)، أمّا الكاتبُ نفسُه فلا مُستدعيَ مشروعاً له — وإبقاءُ كاتبٍ يعيد
  //  كتابة التاريخ الماليّ في المستودع يعني أنه سيُنادى يوماً بالسهو.
  //  والبديلُ `server/patients/branch_access*.ts`: إتاحةٌ لا نقل.

  // Visits
  //
  // All reads filter `deleted_at IS NULL` so soft-deleted rows stay in
  // the table for forensic / restoration but never reach the UI.
  async getVisitsByPatientId(patientId: number): Promise<Visit[]> {
    return await db.select().from(visits)
      .where(and(eq(visits.patientId, patientId), isNull(visits.deletedAt)))
      .orderBy(desc(visits.visitDate));
  }
  async getVisitsByPatientIds(patientIds: number[]): Promise<Visit[]> {
    if (patientIds.length === 0) return [];
    return await db.select().from(visits)
      .where(and(inArray(visits.patientId, patientIds), isNull(visits.deletedAt)))
      .orderBy(desc(visits.visitDate));
  }
  async getVisitsByBranch(branchId: number): Promise<Visit[]> {
    return await db.select().from(visits)
      .where(and(eq(visits.branchId, branchId), isNull(visits.deletedAt),
        belongsToActivePatientSql("visits")))
      .orderBy(desc(visits.visitDate));
  }
  async createVisit(insertVisit: InsertVisit, tx?: any): Promise<Visit> {
    const { customDate, ...visitData } = insertVisit as InsertVisit & { customDate?: string | null };
    
    const valuesToInsert: any = { ...visitData };
    
    if (customDate) {
      const baghdadOffset = 3 * 60 * 60 * 1000;
      const nowBaghdad = new Date(Date.now() + baghdadOffset);
      const todayBaghdad = nowBaghdad.toISOString().split('T')[0];
      
      if (customDate !== todayBaghdad) {
        const currentHours = nowBaghdad.getUTCHours();
        const currentMinutes = nowBaghdad.getUTCMinutes();
        const currentSeconds = nowBaghdad.getUTCSeconds();
        
        const [year, month, day] = customDate.split('-').map(Number);
        const backdatedBaghdad = new Date(Date.UTC(year, month - 1, day, currentHours, currentMinutes, currentSeconds));
        valuesToInsert.visitDate = new Date(backdatedBaghdad.getTime() - baghdadOffset);
      }
    }

    // Attribute the visit to a case (Phase 3) unless one was already provided.
    if (valuesToInsert.caseId == null && valuesToInsert.patientId) {
      valuesToInsert.caseId = await this.resolveCaseId(valuesToInsert.patientId, { treatmentType: valuesToInsert.treatmentType ?? null }, tx);
    }

    const [visit] = await (tx ?? db).insert(visits).values(valuesToInsert).returning();
    return visit;
  }
  // Soft delete: mark the row instead of removing it. Reads filter on
  // `deleted_at IS NULL` so it disappears from the UI, but the data
  // stays for restoration if a delete was a mistake. If we ever need
  // hard delete, do it deliberately via SQL — the BEFORE DELETE trigger
  // will mirror the row into visits_forensic_log.
  async deleteVisit(id: number): Promise<void> {
    await db.update(visits)
      .set({ deletedAt: new Date() })
      .where(eq(visits.id, id));
  }
  async updateVisit(id: number, updates: { details?: string | null; notes?: string | null; treatmentType?: string | null; sessionCount?: number | null; cost?: number | null; visitDate?: Date | null }): Promise<Visit> {
    const [updated] = await db.update(visits)
      .set(updates)
      .where(eq(visits.id, id))
      .returning();
    return updated;
  }

  // Payments
  async getPaymentsByPatientId(patientId: number, tx?: any): Promise<Payment[]> {
    return await (tx ?? db).select().from(payments).where(eq(payments.patientId, patientId)).orderBy(desc(payments.date));
  }
  async getPaymentsByPatientIds(patientIds: number[]): Promise<Payment[]> {
    if (patientIds.length === 0) return [];
    return await db.select().from(payments).where(inArray(payments.patientId, patientIds)).orderBy(desc(payments.date));
  }
  async getPaymentsByBranch(branchId: number, date?: Date): Promise<Payment[]> {
    // Simplified date filtering for report
    return await db.select().from(payments)
      .where(and(eq(payments.branchId, branchId), belongsToActivePatientSql("payments")));
  }
  /**
   * دفعةٌ بهوية جهازٍ محسومةٍ **داخل معاملتها**.
   *
   * القرار والكتابة حدثٌ واحد: قفلُ الخيط ثم قراءة المرشّحين ثم الإدراج.
   * فلا يمرّ تخصيصٌ متزامن بين «لا مرشّح» وبين كتابة دفعةٍ بلا هوية.
   * والمحاسبة خارجها كما كانت — القيد اليومي يبقى حيث هو ولم يتغيّر.
   */
  async createPaymentAttributed(
    insertPayment: InsertPayment,
    attribution: {
      serviceType: "prosthetic" | "medical_support";
      requestedEpisodeId: unknown;
      explicitLegacy: boolean;
    },
    //  معاملةُ المُستدعي، إن كان الإدراجُ جزءاً من عمليةٍ أكبر — فتُدرَج
    //  الدفعةُ ويُقيَّد رصيدُها في خطة الجلسات **معاً أو لا يقع شيء**.
    outerTx?: any,
  ): Promise<Payment> {
    const run = async (tx: any) => {
      const episodeId = await resolveDeviceTargetTx(tx, {
        patientId: insertPayment.patientId as number,
        serviceType: attribution.serviceType,
        requestedEpisodeId: attribution.requestedEpisodeId,
        explicitLegacy: attribution.explicitLegacy,
        //  المال يُنسب لجهازٍ بيع فعلاً: قيد الصنع أو مسلَّم.
        eligibleStatuses: ["in_manufacturing", "delivered"],
        chooseMessage: "حدّد الجهاز الذي تخصّه الدفعة — أو اختر «رصيد جهاز قديم/غير مخصَّص»",
      });
      return await this.insertPaymentRow({ ...insertPayment, deviceEpisodeId: episodeId } as any, tx);
    };
    return outerTx ? await run(outerTx) : await db.transaction(run);
  }

  async createPayment(insertPayment: InsertPayment, tx?: any): Promise<Payment> {
    return await this.insertPaymentRow(insertPayment, tx);
  }

  private async insertPaymentRow(insertPayment: InsertPayment, tx?: any): Promise<Payment> {
    let dateValue: Date;
    if (insertPayment.date) {
      const dateStr = String(insertPayment.date);
      if (dateStr.includes('T')) {
        const baghdadOffset = 3 * 60 * 60 * 1000;
        const parsed = new Date(dateStr + 'Z');
        dateValue = new Date(parsed.getTime() - baghdadOffset);
      } else {
        dateValue = new Date(dateStr);
      }
    } else {
      dateValue = new Date();
    }
    const paymentData: any = {
      ...insertPayment,
      date: dateValue,
    };
    //  مَن سجّلها (ترحيل ٢٢٥): المُمرَّرُ صراحةً، وإلّا موظّفُ الطلب الجاري.
    if (paymentData.createdBy == null) paymentData.createdBy = currentPaymentActorId();
    //  والبطاقةُ التي وصلها المبلغ حوالةً (§4.je): ما اختارته نافذةُ الدفع لهذا الطلب، ولصفٍّ بمالٍ موجب وحده؛ وغيرُ ذلك نقد.
    paymentData.qiCardId = await qiCardForNewPayment(paymentData.qiCardId, Number(paymentData.amount), paymentData.isFreeSessions === true, tx);
    // Attribute the payment to a case (Phase 3) unless one was already provided,
    // resolved from its treatment tag (أطراف/مساند/نوع العلاج).
    //  ══ **وكلُّ دفعةٍ لها قسم** (§4.hh — طلبُ المالك ٢٠٢٦-١١-٢٩) ══════════════════════════════════════
    //  `resolveCaseId` لا يُرجع `null` إلّا لمريضٍ لا قسمَ له أصلاً — فتُكتب الدفعةُ خارجَ كلّ بطاقة، ويُصحَّح مبلغُها فيتحرّك السجلُّ
    //  والدفترُ والإجماليّ ولا تتحرّك بطاقةُ القسم. فقبل الإدراج: **المزامنةُ تفتح أقسامَه من إشاراته** (أعلامُه وأوامرُه ودفعاتُه
    //  الموسومة) ثمّ يُعاد الحلّ؛ وبعده إن بقيت بلا قسم ووسمُها يقول نوعاً (إشارةٌ صلبة لم تكن في القاعدة قبلها) مزامنةٌ ثانية.
    //  **ولا رفض**: مريضٌ بلا أيّ إشارة (لا عَلَم ولا أمر ولا وسم) تُحفظ دفعتُه بلا قسم كما كانت — الاستقبالُ يقبض المالَ ولا يُردّ
    //  عن الشبّاك لشكل البيانات، وحزمُ الاختبار تُنشئ مرضى بلا أعلام وتدفع لهم (`test:payment-guard` أ/ب). فتُعرض «بلا قسم» بتحذيرٍ
    //  ومجموعٍ يقوله الخادم (`unattributedPaid`)، ويتبنّاها قسمُها حين يُفتح (`adoptCaselessRowsTx`)، وتصحيحُها يعيد نسبتها (`case_home.ts`).
    const tagOf = paymentData.paymentTreatmentType ?? null;
    if (paymentData.caseId == null && paymentData.patientId) {
      paymentData.caseId = await this.resolveCaseId(paymentData.patientId, { tag: tagOf }, tx);
      if (paymentData.caseId == null) {
        await this.syncPatientCases(paymentData.patientId, tx);
        paymentData.caseId = await this.resolveCaseId(paymentData.patientId, { tag: tagOf }, tx);
      }
    }
    let [payment] = await (tx ?? db).insert(payments).values(paymentData).returning();
    if (payment.caseId == null && caseTypeOfPaymentTag(tagOf) != null) {
      await this.syncPatientCases(payment.patientId, tx);
      const [reread] = await (tx ?? db).select().from(payments).where(eq(payments.id, payment.id));
      if (reread) payment = reread;
    }
    if (payment.caseId == null) {
      console.warn(`[payments] الدفعة #${payment.id} للمريض #${payment.patientId} بلا قسم — لا قسمَ للمريض ولا إشارةَ تفتحه (تظهر «بلا قسم»)`);
    }
    //  وشرائطُ الدفعة الكبيرة لمَن سجّلها (§4.ga) — تُعلَن مع الردّ الناجح وحده، فمعاملةٌ تراجعت لا تُعلَن.
    notePaymentAmount(payment.amount);
    //  وجلساتٌ مدفوعة (لا هديةٌ ولا سدادُ دين) شراءٌ ⟵ «نزّل التطبيق للمريض» (بوابةُ المريض).
    if (Number(payment.sessionCount ?? 0) > 0 && !payment.isFreeSessions && Number(payment.amount) > 0) notePortalInvite(payment.patientId);
    //  وجلساتُ علاجٍ طبيعيّ دخلت (مدفوعةً أو مهداة) ⟵ «رتّب مواعيد هذه الجلسات» (مواعيدُ البكج تلقائياً).
    if (Number(payment.sessionCount ?? 0) > 0 && Number(payment.amount) >= 0 && caseTypeOfPaymentTag(payment.paymentTreatmentType) === "physiotherapy") noteSessionSeries(payment.patientId);
    //  تنبيهُ المسؤول بكلّ مبلغٍ يدخل (§4.by) — داخل المعاملة نفسِها، فدفعةٌ تُلغى بالتراجع لا تُبلَّغ.
    await notifyPaymentReceived(tx ?? null, {
      paymentId: payment.id, patientId: payment.patientId, branchId: payment.branchId, amount: payment.amount,
      caseId: payment.caseId, treatmentTag: payment.paymentTreatmentType, date: payment.date,
    });
    return payment;
  }
  async deletePayment(id: number): Promise<void> {
    await db.delete(payments).where(eq(payments.id, id));
  }

  // ══ عددُ الجلسات وحده — لا كاتبَ ثانٍ لنوع العلاج (متابعةُ تحكّم تصحيح
  // الدفعات، القسم أ، 2026-08-29) ═══════════════════════════════════════
  // كانت تكتب `paymentTreatmentType` أيضاً — حتى حين لا يصل، فيُمحى صامتاً
  // (راجع server/routes.ts: PATCH /api/payments/:id/session-info). صار
  // العمودُ خارج توقيع هذه الدالّة كلّياً: لا معاملَ يُغري باستدعاءٍ
  // خاطئ، ولا كاتبَ إعادةِ وسمٍ ثانياً غير `updatePayment`/تصحيح الدفعات.
  async updatePaymentSessionInfo(id: number, sessionCount: number | null): Promise<any> {
    //  **قفلُ صفّ الدفعة قبل قراءة `before`**: تعديلان متزامنان كانا يقرآن
    //  العددَ القديم نفسَه فتُطرَح دلتاهما من الخطة مرّتين (٦⟶٣ و٦⟶٤ يطرحان
    //  ٥ بينما الصفُّ يقول ٤). والقراءةُ والكتابةُ والمصالحةُ في معاملةٍ واحدة.
    return await db.transaction(async (tx) => {
      //  صفُّ المريض أوّلاً — راجع `lockPatientForPaymentWriteTx`.
      await this.lockPatientForPaymentWriteTx(tx, id);
      await tx.execute(sql`SELECT id FROM payments WHERE id = ${id} FOR UPDATE`);
      const [before] = await tx.select().from(payments).where(eq(payments.id, id));
      const [updated] = await tx.update(payments)
        .set({ sessionCount })
        .where(eq(payments.id, id))
        .returning();
      await this.reconcileGiftPlanTx(tx, before ?? null, updated ?? null);
      return updated;
    });
  }

  async updatePayment(id: number, data: { amount?: number, notes?: string | null, sessionCount?: number | null, paymentTreatmentType?: string | null, date?: Date | null, isFreeSessions?: boolean }): Promise<any> {
    //  **القراءةُ والكتابةُ ومصالحةُ الخطة في معاملةٍ واحدة بقفل صفّ الدفعة**
    //  — تعديلان متزامنان كانا يقرآن `before` نفسَه فتُطرَح دلتاهما مرّتين.
    return await db.transaction(async (tx) => {
    //  صفُّ المريض أوّلاً — راجع `lockPatientForPaymentWriteTx`.
    await this.lockPatientForPaymentWriteTx(tx, id);
    await tx.execute(sql`SELECT id FROM payments WHERE id = ${id} FOR UPDATE`);
    const [before] = await tx.select().from(payments).where(eq(payments.id, id));
    const [updated] = await tx.update(payments)
      .set(data)
      .where(eq(payments.id, id))
      .returning();
    // When the payment's service tag ACTUALLY changes (e.g. a طرف that was
    // mistakenly recorded under علاج), make its case follow. The edit dialogs
    // always send paymentTreatmentType, so an amount/notes-only edit must NOT
    // trigger a re-sync — that used to silently re-attribute the payment and
    // re-run the cost floor over admin-set numbers. total_cost/flags are never
    // touched, so reports are unaffected.
    if (updated && data.paymentTreatmentType !== undefined && tagChanged(before?.paymentTreatmentType, data.paymentTreatmentType)) {
      await this.reattachPaymentCase(updated.id, updated.patientId, data.paymentTreatmentType ?? null, tx);
    }
    //  وتصحيحُ هديّةٍ **مقيَّدة** يُصحِّح الخطةَ معها — والقديمةُ غيرُ
    //  المقيَّدة لا يُطرَح منها شيء (ترحيل ٠٨٧).
    await this.reconcileGiftPlanTx(tx, before ?? null, updated ?? null);
    return updated;
    });
  }

  // Re-resolve (and if needed create) the case a payment belongs to after its
  // service tag was edited. Additive only. The stale attribution is cleared
  // FIRST so the sync computes attribution/floor on the payment's NEW identity
  // (a retag away from أطراف no longer leaves the money counted on the طرف),
  // then sync's exact-tag/fallback rules re-home it; resolveCaseId is the
  // final safety net.
  /**
   * كانت خاصّة، وصارت عامّةً كي ينادِيها مسارُ تصحيح الدفعات المحمية أيضاً
   * (server/payments/correction_store.ts).
   *
   * ══ وضعان — والفرقُ مقصود (متابعةُ تحكّم تصحيح الدفعات، القسم ب،
   * 2026-08-29) ═══════════════════════════════════════════════════════
   * **بلا `tx`** (المسارُ التاريخيّ — `updatePayment` وغيرُه): أطلِق وانسَ
   * كما كان دائماً؛ خطأٌ هنا لا يُفشل التعديلَ الأساسيّ الذي نجح بالفعل.
   * والخطواتُ الثلاث صارت **معاملةً واحدةً خاصّةً بها** (لم تكن كذلك من
   * قبل: فشلُ الخطوة الثانية كان يترك `case_id = NULL` معلَّقاً بلا
   * إعادة إسناد) — تحسينٌ صرف، لا تغييرَ في عقد «لا يُفشل المستدعي».
   *
   * **ومع `tx`** (تصحيحُ دفعةٍ محميّة): تنضمّ إلى معاملة المستدعي —
   * **بلا try**؛ فشلٌ حقيقيّ يجب أن يصعد فيُسقط تلك المعاملةَ كاملةً
   * (القيدَ والدفعةَ وحالةَ الطلب معاً)، لا خطوةً بعديةً قد تضيع بصمت.
   */
  async reattachPaymentCase(paymentId: number, patientId: number, tag: string | null, tx?: any): Promise<void> {
    //  البند ٣٥ (§4.bg): **مسحُ الوسم لا ينقل المال**. وسمٌ فارغ لا يقول قسماً، فإعادةُ النسبة كانت تخمّن —
    //  إلى العلاج الطبيعي (احتياطيّ المزامنة) أو إلى «القسم الأوّل». فتبقى الدفعةُ في حالتها.
    if (!tag || tag.trim() === "") return;
    const body = async (t: any) => {
      await t.update(payments).set({ caseId: null }).where(eq(payments.id, paymentId));
      await this.syncPatientCases(patientId, t);
      const [row] = await t.select({ caseId: payments.caseId }).from(payments).where(eq(payments.id, paymentId));
      if (!row?.caseId) {
        const caseId = await this.resolveCaseId(patientId, { tag }, t);
        if (caseId) await t.update(payments).set({ caseId }).where(eq(payments.id, paymentId));
      }
    };
    if (tx) {
      await body(tx);
      return;
    }
    try {
      await db.transaction(body);
    } catch (e) {
      console.error(`[reattachPaymentCase] payment ${paymentId} failed:`, e);
    }
  }

  // Documents
  async getDocumentsByPatientId(patientId: number): Promise<Document[]> {
    return await db.select().from(documents).where(eq(documents.patientId, patientId)).orderBy(desc(documents.uploadedAt));
  }
  async createDocument(insertDocument: InsertDocument): Promise<Document> {
    const [document] = await db.insert(documents).values(insertDocument).returning();
    return document;
  }
  async deleteDocument(id: number): Promise<void> {
    await db.delete(documents).where(eq(documents.id, id));
  }

  // Custom Stats
  async getCustomStats(branchId?: number, includeGlobal: boolean = true): Promise<CustomStat[]> {
    if (branchId) {
      // Get branch-specific stats and optionally global stats
      if (includeGlobal) {
        return await db.select().from(customStats)
          .where(or(
            eq(customStats.branchId, branchId),
            eq(customStats.isGlobal, true)
          ))
          .orderBy(desc(customStats.createdAt));
      }
      return await db.select().from(customStats)
        .where(eq(customStats.branchId, branchId))
        .orderBy(desc(customStats.createdAt));
    }
    // Get all stats (admin view)
    return await db.select().from(customStats).orderBy(desc(customStats.createdAt));
  }

  async getCustomStat(id: number): Promise<CustomStat | undefined> {
    const [stat] = await db.select().from(customStats).where(eq(customStats.id, id));
    return stat;
  }

  async createCustomStat(insertStat: InsertCustomStat): Promise<CustomStat> {
    const [stat] = await db.insert(customStats).values(insertStat).returning();
    return stat;
  }

  async updateCustomStat(id: number, updates: Partial<InsertCustomStat>): Promise<CustomStat | undefined> {
    const [updated] = await db.update(customStats)
      .set(updates)
      .where(eq(customStats.id, id))
      .returning();
    return updated;
  }

  async deleteCustomStat(id: number): Promise<void> {
    await db.delete(customStats).where(eq(customStats.id, id));
  }

  // Expenses
  async getExpenses(branchId?: number, startDate?: string, endDate?: string): Promise<Expense[]> {
    let query = db.select().from(expenses);
    const conditions = [];
    
    if (branchId) {
      conditions.push(eq(expenses.branchId, branchId));
    }
    if (startDate) {
      conditions.push(gte(expenses.expenseDate, startDate));
    }
    if (endDate) {
      conditions.push(lte(expenses.expenseDate, endDate));
    }
    
    if (conditions.length > 0) {
      return await db.select().from(expenses).where(and(...conditions)).orderBy(desc(expenses.expenseDate));
    }
    return await db.select().from(expenses).orderBy(desc(expenses.expenseDate));
  }

  async getExpense(id: number): Promise<Expense | undefined> {
    const [expense] = await db.select().from(expenses).where(eq(expenses.id, id));
    return expense;
  }

  async createExpense(insertExpense: InsertExpense): Promise<Expense> {
    const [expense] = await db.insert(expenses).values(insertExpense).returning();
    return expense;
  }

  async updateExpense(id: number, updates: Partial<InsertExpense>): Promise<Expense | undefined> {
    const [updated] = await db.update(expenses)
      .set(updates)
      .where(eq(expenses.id, id))
      .returning();
    return updated;
  }

  async deleteExpense(id: number): Promise<void> {
    await db.delete(expenses).where(eq(expenses.id, id));
  }

  async getExpensesByCategory(branchId?: number, startDate?: string, endDate?: string): Promise<{category: string, total: number}[]> {
    const conditions = [];
    if (branchId) {
      conditions.push(eq(expenses.branchId, branchId));
    }
    if (startDate) {
      conditions.push(gte(expenses.expenseDate, startDate));
    }
    if (endDate) {
      conditions.push(lte(expenses.expenseDate, endDate));
    }

    const query = conditions.length > 0
      ? db.select({
          category: expenses.category,
          total: sql<number>`SUM(${expenses.amount})::integer`
        }).from(expenses).where(and(...conditions)).groupBy(expenses.category)
      : db.select({
          category: expenses.category,
          total: sql<number>`SUM(${expenses.amount})::integer`
        }).from(expenses).groupBy(expenses.category);

    return await query;
  }

  // Returns the distinct, non-empty subcategories that have been used for the
  // given category, sorted by recent-first usage so the most-likely match
  // surfaces first in the autocomplete dropdown. Optionally branch-scoped.
  async getExpenseSubcategories(category: string, branchId?: number): Promise<string[]> {
    const conditions = [eq(expenses.category, category), sql`${expenses.subcategory} IS NOT NULL AND ${expenses.subcategory} <> ''`];
    if (branchId) conditions.push(eq(expenses.branchId, branchId));
    const rows = await db
      .select({ sub: expenses.subcategory, last: sql<string>`MAX(${expenses.createdAt})` })
      .from(expenses)
      .where(and(...conditions))
      .groupBy(expenses.subcategory)
      .orderBy(sql`MAX(${expenses.createdAt}) DESC`);
    return rows.map((r) => r.sub).filter((s): s is string => !!s);
  }

  // Installment Plans
  //  **وخططُ التقسيط النشِطة تصفّي المحذوف كأيّ قائمةٍ ماليةٍ فعّالة**
  //  (مراجعة ٢٠٢٦-٠٨-٢٤ — القسم ب). والصفُّ نفسُه يبقى، ويظهر ثانيةً عند
  //  الاستعادة — نفسُ قاعدة الفواتير والدفعات.
  async getInstallmentPlans(branchId?: number): Promise<InstallmentPlan[]> {
    const conds: any[] = [belongsToActivePatientSql("installment_plans")];
    if (branchId) conds.push(eq(installmentPlans.branchId, branchId));
    return await db.select().from(installmentPlans)
      .where(and(...conds))
      .orderBy(desc(installmentPlans.createdAt));
  }

  async getInstallmentPlansByPatient(patientId: number): Promise<InstallmentPlan[]> {
    return await db.select().from(installmentPlans)
      .where(eq(installmentPlans.patientId, patientId))
      .orderBy(desc(installmentPlans.createdAt));
  }

  async getInstallmentPlan(id: number): Promise<InstallmentPlan | undefined> {
    const [plan] = await db.select().from(installmentPlans).where(eq(installmentPlans.id, id));
    return plan;
  }

  async createInstallmentPlan(insertPlan: InsertInstallmentPlan): Promise<InstallmentPlan> {
    const [plan] = await db.insert(installmentPlans).values(insertPlan).returning();
    return plan;
  }

  async updateInstallmentPlan(id: number, updates: Partial<InsertInstallmentPlan>): Promise<InstallmentPlan | undefined> {
    const [updated] = await db.update(installmentPlans)
      .set(updates)
      .where(eq(installmentPlans.id, id))
      .returning();
    return updated;
  }

  async deleteInstallmentPlan(id: number): Promise<void> {
    await db.delete(installmentPlans).where(eq(installmentPlans.id, id));
  }

  // Accounting
  /**
   * `opts.baghdadDays` — يُفسَّر المدى **أيّاماً بغدادية** لا UTC.
   *
   * ══ لماذا خيارٌ لا سلوكٌ عامّ ═══════════════════════════════════════
   * التقريرُ اليومي يعدّ زياراتِه بحدود يوم بغداد، فلو حُسب مالُه بحدود UTC
   * لاختلف النطاقان ثلاثَ ساعات: دفعةٌ في الواحدة ليلاً بتوقيت بغداد تقع
   * في جدول الزيارات ولا تقع في ملخّصه المالي — رقمان في صفحةٍ واحدة.
   *
   * **وصفحةُ المحاسبة تبقى على ما كانت عليه حرفاً**: تغييرُ حدودها كان
   * سيزحزح كلَّ رقمٍ تاريخيّ عند حدود اليوم بلا أن يطلب أحد. فالخيارُ
   * صريحٌ ومَن يحتاجه يطلبه.
   */
  /**
   *  ══ رصيدُ كلّ مريضٍ في فرعٍ بعينه — البند ١٢ (§4.bc، ٢٠٢٦-١٠-٠١) ══════════════════════════
   *  قاعدةُ المالك: «الدينُ يُسدَّد في الفرع الذي عليه الدين». فكلفةُ المريض على الفرع = ما قُيِّد له في دفتر الكلف
   *  **في ذلك الفرع**، ومدفوعُه = ما دُفع **في ذلك الفرع**. وكان الدَّينُ يُنسَب إلى فرع التسجيل كلُّه (`patients.total_cost`)
   *  والدفعُ إلى فرع القبض، فمريضٌ مسجَّلٌ في كربلاء خدمتُه ودَينُه ودفعُه في ذي قار (زين العابدين وليد) يظهر ديناً
   *  كاملاً على كربلاء وسالباً على ذي قار.
   *  **وما لا يغطّيه الدفتر** (`total_cost` − مجموعُ قيوده — ملفٌّ واحد على الإنتاج) يُنسَب إلى فرع التسجيل: فلا يختفي
   *  دَين، ومجموعُ الفروع = مجموعُ `total_cost` كما كان. وقيدٌ بلا فرع كذلك (§4.kf). وبلا فرع (كلُّ الفروع): `total_cost` وكلُّ الدفعات.
   *  **مصدرٌ واحد** لـ«الديون» و«نسبة التحصيل» في `getAccountingSummary` ولقائمة المدينين.
   *  **وجلسةُ العلاج الطبيعي التي لم تُحضر ليست ديناً** (`unattended`، §4.kg) — لا تتجاوز ما بقي على المريض في الفرع.
   */
  async getPatientBranchBalances(branchId?: number, unattended?: Map<number, PatientUnattended>): Promise<PatientBranchBalance[]> {
    const notDue = unattended ?? await loadPhysioUnattended();
    const rows = branchId
      ? await db.execute(sql`
          SELECT p.id AS patient_id,
                 COALESCE(l.amt, 0)
                   + CASE WHEN p.branch_id = ${branchId} THEN COALESCE(p.total_cost, 0) - COALESCE(lt.amt, 0) ELSE 0 END
                   AS cost,
                 COALESCE(y.amt, 0) AS paid,
                 y.last AS last_payment
            FROM patients p
            LEFT JOIN (SELECT patient_id, SUM(amount) AS amt FROM cost_entries WHERE branch_id = ${branchId} GROUP BY 1) l
                   ON l.patient_id = p.id
            LEFT JOIN (SELECT patient_id, SUM(amount) AS amt FROM cost_entries WHERE branch_id IS NOT NULL GROUP BY 1) lt
                   ON lt.patient_id = p.id
            LEFT JOIN (SELECT patient_id, SUM(amount) AS amt, MAX(date) AS last FROM payments WHERE branch_id = ${branchId} GROUP BY 1) y
                   ON y.patient_id = p.id
           WHERE p.deleted_at IS NULL
             AND (p.branch_id = ${branchId} OR l.patient_id IS NOT NULL OR y.patient_id IS NOT NULL)`)
      : await db.execute(sql`
          SELECT p.id AS patient_id, COALESCE(p.total_cost, 0) AS cost,
                 COALESCE(y.amt, 0) AS paid, y.last AS last_payment
            FROM patients p
            LEFT JOIN (SELECT patient_id, SUM(amount) AS amt, MAX(date) AS last FROM payments GROUP BY 1) y
                   ON y.patient_id = p.id
           WHERE p.deleted_at IS NULL`);
    return ((rows as any).rows ?? []).map((r: any) => {
      const cost = Number(r.cost) || 0, paid = Number(r.paid) || 0;
      const u = notDue.get(Number(r.patient_id));
      const part = !u ? 0 : branchId ? u.byBranch.get(branchId) ?? 0 : u.amount;
      return {
        patientId: Number(r.patient_id), cost, paid, lastPaymentDate: r.last_payment ?? null,
        unattended: Math.min(part, Math.max(0, cost - paid)),
      };
    });
  }

  /**
   *  **«الديون» برقمٍ واحد** (المراجعةُ الشاملة ٢٠٢٦-١٠-٠٢، §4.bo) — مجموعُ أرصدة المدينين وحدهم بفرع القيد، بالصيغة نفسِها
   *  التي يحسب بها `getAccountingSummary.totalRemaining` (§4.bc، §4.bf). فـ«المتبقّي» في الرئيسية وصفحة الإيرادات والبريد
   *  الليلي يقرأ من هنا، ولا يطرح رصيدَ مريضٍ دائنٍ من دَين آخر، ولا ينسب دَيناً إلى غير فرعه.
   */
  async getDebtsTotal(branchId?: number): Promise<number> {
    const balances = await this.getPatientBranchBalances(branchId);
    return balances.reduce((s, b) => s + Math.max(0, owedOf(b)), 0);
  }

  async getAccountingSummary(branchId?: number, startDate?: string, endDate?: string, opts?: { baghdadDays?: boolean }): Promise<{
    totalRevenue: number;
    totalPaid: number;
    totalRemaining: number;
    /** أرصدةُ المرضى الدائنة (دفعوا أكثر من كلفتهم) — تحتاج تسوية (البند ١٦، §4.bf). */
    totalCredits: number;
    /** جلساتُ علاجٍ طبيعي محدَّدة لم تُحضر ولم تُدفع — خارج `totalRemaining` (§4.kg). */
    totalUnattended: number;
    totalExpenses: number;
    netProfit: number;
    collectionRate: number;
    effectiveStartDate: string | null;
    effectiveEndDate: string;
    daysInRange: number;
    // ══ التفصيلُ بالأقسام الثلاثة ═══════════════════════════════════════
    // **قسمٌ لكلٍّ منها، لا دلوَ «أجهزة» يبتلع اثنين.** وكلُّ حقلٍ يصالِح
    // الإجماليَّ المرجعي أعلاه إلى الدينار:
    //   prosthetic + medical_support + physiotherapy + unclassified = الإجمالي
    //
    // و`revenue` و`paid` **لا يُخلطان**: الأول ما بيع (قيدُ كلفة)، والثاني
    // ما قُبض (دفعة). وكانا يُسمَّيان «وارداً» معاً فيُقرأ أحدهما مكان الآخر.
    //
    // و`devicesCombined` و`grandTotal` **مشتقّان لا مخزَّنان**: تجميعُ تقريرٍ
    // لا قسمٌ رابع، فلا يمكن لصفٍّ أن يُصنَّف بأيّهما.
    //
    // والمصاريفُ تبقى على نموذجها القائم (أجهزة · علاج طبيعي · مشترك):
    //   devices.expenses + physio.expenses + shared.expenses = totalExpenses
    // و«مشترك» ليس قسماً سريرياً — مصروفٌ لا يخصّ قسماً بعينه.
    byDepartment: {
      prosthetic: { revenue: number; paid: number };
      medical_support: { revenue: number; paid: number };
      physiotherapy: { revenue: number; paid: number };
      /** مالُ أجهزةٍ مؤكَّد لم يُثبَت نوعُه — قديمٌ حصراً، ومبيعاتٌ فقط. */
      legacyDevicesUnsplit: { revenue: number };
      /** ما لم تحسمه علاقةٌ ولا مصدرٌ قاطع — يُعرَض ولا يُوزَّع. */
      unclassified: { revenue: number; paid: number };
    };
    /** تجميعاتٌ مشتقّة — انظر `DepartmentRollups` لمعنى كلٍّ منها. */
    rollups: {
      devicesCombined: { revenue: number; paid: number };
      classifiedTotal: { revenue: number; paid: number };
      grandTotal: { revenue: number; paid: number };
    };
    expensesBySection: {
      devices: number;
      physio: number;
      shared: number;
    };
    /**
     * **التصحيحاتُ والتخفيضات** — قيودُ الكلفة السالبة في الفترة (قلمُ الكلفة، الإلغاء، التصحيح)، ≤ ٠ وبالأقسام نفسِها.
     * جزءٌ من `totalRevenue` لا يُضاف إليه: «المبيعات الإجمالية» = `totalRevenue − reductions.total` (قرارُ المالك ٢٠٢٦-١٠-٠٣).
     */
    reductions: {
      total: number;
      byDepartment: { prosthetic: number; medical_support: number; physiotherapy: number; legacyDevicesUnsplit: number; unclassified: number };
    };
    // يبقى للتوافق الرجعي مع كل قارئٍ قائم — مشتقٌّ من التفصيل أعلاه.
    bySection: {
      devices: { revenue: number; paid: number; expenses: number };
      physio: { revenue: number; paid: number; expenses: number };
      shared: { expenses: number };
      unclassified: { revenue: number; paid: number };
    };
  }> {
    // ---- FLOW semantics (owner's definitions, 2026-07-28) -------------------
    // A period describes the MONEY MOVEMENT inside it, not a registration
    // cohort:
    //   totalPaid      الوارد    = payments dated inside the range
    //   totalRevenue   المبيعات  = cost-ledger entries dated inside the range
    //   totalExpenses  المصاريف  = expenses dated inside the range (inclusive)
    //   netProfit      الصافي    = paid − expenses (cash view, same as the
    //                              daily financial report)
    //   totalRemaining الديون    = lifetime cost − lifetime paid (a stock)
    //   collectionRate            = lifetime paid ÷ lifetime cost
    // The old version attributed revenue to patients REGISTERED in the range
    // and paid to that cohort's lifetime payments; worse, endDate parsed as
    // MIDNIGHT so selecting a single day matched nothing — the dashboard
    // showed zeros for a day that had half a million in payments, while the
    // expenses column (string compare, inclusive) still showed. Every figure
    // here now matches the daily report's definitions.
    //  يومُ بغداد يبدأ قبل يوم UTC بثلاث ساعات، فتُزاح الحدّتان معاً.
    const BAGHDAD_MS = 3 * 60 * 60 * 1000;
    //  ══ البند ١٣ (§4.bd): **يومُ بغداد افتراضاً** ══ كان بلا الخيار يومَ UTC (٠٣:٠٠–٠٣:٠٠ بغداد) لملخّص المحاسبة
    //  ومقارنة الفروع والاتجاه الشهري، ويومَ بغداد للتقرير اليومي والمساعد — تعريفان لليوم. و`baghdadDays: false` وحده يُبقي القديم.
    const shift = opts?.baghdadDays === false ? 0 : -BAGHDAD_MS;
    const rangeStart = startDate ? new Date(new Date(startDate).getTime() + shift) : null;
    const endExclusive = endDate
      ? new Date(new Date(endDate).getTime() + 24 * 60 * 60 * 1000 + shift)
      : null;

    //  **والمحذوفُ خارج تدفّق الفترة أيضاً** (مراجعة ٢٠٢٦-٠٨-٢٤ — القسم ب):
    //  الشرطُ السابق كان يصفّي أرقامَ «المخزون» (الدَّين ونسبة التحصيل)
    //  وحدها ويترك أرقامَ «التدفّق» (الوارد والمبيعات لفترةٍ) تقرأ دفعاتِ
    //  وقيودَ المحذوفين. فمريضٌ حُذف اليوم يبقى مبلغُه في «وارد اليوم» حتى
    //  بعد خروجه من كلّ شاشةٍ أخرى — تناقضٌ لا يراه المستخدمُ سببَه.
    const paidConds: any[] = [belongsToActivePatientSql("payments")];
    if (branchId) paidConds.push(eq(payments.branchId, branchId));
    if (rangeStart) paidConds.push(gte(payments.date, rangeStart));
    if (endExclusive) paidConds.push(sql`${payments.date} < ${endExclusive}`);
    const paidWhere = and(...paidConds);
    const paidQuery = await db.select({ total: sql<string>`COALESCE(SUM(${payments.amount}), 0)` })
      .from(payments).where(paidWhere);
    const totalPaid = Number(paidQuery[0]?.total) || 0;

    const revConds: any[] = [belongsToActivePatientSql("cost_entries"), sql`${costEntries.source} <> ${BALANCE_ONLY_COST_SOURCE}`];
    if (branchId) revConds.push(eq(costEntries.branchId, branchId));
    if (rangeStart) revConds.push(gte(costEntries.createdAt, rangeStart));
    if (endExclusive) revConds.push(sql`${costEntries.createdAt} < ${endExclusive}`);
    const revWhereFlow = and(...revConds);
    const revQuery = await db.select({ total: sql<string>`COALESCE(SUM(${costEntries.amount}), 0)` })
      .from(costEntries).where(revWhereFlow);
    const totalRevenue = Number(revQuery[0]?.total) || 0;

    // Lifetime stock figures (branch-scoped, deliberately undated): what the
    // patients still owe overall, and how much of everything sold has been
    // collected. These don't change when the user narrows the period — debt
    // is debt whichever week you look at it through.
    //  **والمحذوفُ خارج الطرفين معاً** (ترحيل ٠٦٨): كلفتُه لا تُحسب ديناً
    //  ومدفوعُه لا يُحسب تحصيلاً. وإسقاطُ أحدهما دون الآخر يقلب «نسبة
    //  التحصيل» — وهي قسمةُ الثاني على الأول.
    //  **والفرعُ بقاعدة البند ١٢** (§4.bc): كلفةُ المريض على الفرع ما قُيِّد له فيه، ومدفوعُه ما دُفع فيه —
    //  من `getPatientBranchBalances` نفسِها التي تبني قائمةَ المدينين، فلا يفترق الرقمان.
    const balances = await this.getPatientBranchBalances(branchId);
    const lifetimeCost = balances.reduce((s, b) => s + b.cost, 0);
    const lifetimePaid = balances.reduce((s, b) => s + b.paid, 0);

    // Get total expenses
    const expenseConditions = [];
    if (branchId) expenseConditions.push(eq(expenses.branchId, branchId));
    if (startDate) expenseConditions.push(gte(expenses.expenseDate, startDate));
    if (endDate) expenseConditions.push(lte(expenses.expenseDate, endDate));

    const expensesQuery = expenseConditions.length > 0
      ? await db.select({ total: sql<string>`COALESCE(SUM(${expenses.amount}), 0)` })
          .from(expenses).where(and(...expenseConditions))
      : await db.select({ total: sql<string>`COALESCE(SUM(${expenses.amount}), 0)` })
          .from(expenses);
    const totalExpenses = Number(expensesQuery[0]?.total) || 0;

    // ---- revenue-stream breakdown (reconciles to the grand totals) ---------
    // Paid per bucket = payments IN THE RANGE tagged to a case of that bucket
    // (case_id NULL rows land in the "unclassified" remainder). Revenue per
    // bucket = the evidence ladder below — case_id first, then the device
    // episode, then the deterministic sources; ambiguous sources (registration,
    // opening, …) stay in the remainder rather than being guessed.
    // ══ المقبوض بالقسم — من حالة الدفعة نفسها ═══════════════════════════
    //  `payments.case_id` علاقةٌ مهيكلة قائمة منذ الطور الثالث، ونوعُ الحالة
    //  **هو** القسم. فلا مطابقةَ نصٍّ ولا استنتاجٌ من أعلام المريض.
    const paidByDept = await db
      .select({
        dept: patientCases.caseType,
        total: sql<string>`COALESCE(SUM(${payments.amount}), 0)`,
      })
      .from(payments)
      .innerJoin(patientCases, eq(payments.caseId, patientCases.id))
      .where(paidWhere)
      .groupBy(patientCases.caseType);

    // ══ المبيعات بالقسم — سلَّمُ أدلّةٍ من الأقوى إلى الأضعف ═══════════════
    //
    //  ١) **`case_id`** (ترحيل ٠٥٦) — العلاقةُ المهيكلة نفسُها التي يقرأ منها
    //     المقبوضُ أعلاه، فلا ينحرف النصفان. هذه سلطةُ كلّ صفٍّ جديد.
    //
    //  ٢) **`device_episode_id`** — والحلقةُ تحمل `case_id` غيرَ فارغ بحكم
    //     المخطّط، فتحسم الطرفَ من المسند **يقيناً** لصفٍّ قديمٍ لا يحمل
    //     حالة. دليلٌ بنيويّ لا تخمين.
    //
    //  ٣) **مصادرُ العلاج الطبيعي القاطعة** — `physio_pricing` و
    //     `session_backfill` و`new_service`.
    //
    //     والأخيرةُ قاطعةٌ **بحكم التاريخ لا بالاستنتاج**: PR #172 حصر
    //     `POST /api/patients/:id/new-service` في ثلاثةِ أنواعٍ لا رابعَ لها
    //     (جلساتٌ إضافية · استشارة · خدمة أخرى) وردّ الصيانةَ والطرفَ
    //     الجديد والتعديلَ برسالةٍ تدلّ على مسارها. وكلُّها علاجٌ طبيعي في
    //     التصنيف القانوني.
    //
    //     **والتسلسلُ الزمني يجعلها يقيناً لا ترجيحاً**: دُمج #172 في
    //     ٢٠٢٦-٠٧-٢٨ الساعة ٠٤:٥٠ بغداد، وأنشأ ترحيلُ ٠٣٣ جدولَ
    //     `cost_entries` نفسَه في ١٢:٢٠ من اليوم ذاته — بعده بسبع ساعات
    //     ونصف. **فلا صفَّ `new_service` واحدٌ في الدفتر كُتب قبل الحصر**،
    //     ولا يمكن لصفٍّ فيه أن يحمل نوعاً غير الثلاثة.
    //
    //  ٤) **مصادرُ الأجهزة القاطعة** — «تخصيص» و«صيانة»: نعلم يقيناً أنها
    //     **مالُ أجهزة**، ولا نعلم أطرافاً هي أم مساند. فتُجمَع في
    //     `legacy_devices` **ولا تُقسَّم بالتخمين ولا تُدسّ في العلاج
    //     الطبيعي**. وهذا ما كان `main` يعدّه «أجهزة» قبل هذه المرحلة، فتبقى
    //     قيمتُه هي هي — والتوافقُ الرجعي في **الأرقام** لا في شكل JSON وحده.
    //
    //  ٥) وما لا يحسمه شيءٌ من ذلك يبقى **غير مبوَّبٍ ظاهراً**.
    //
    //  ولا مطابقةَ نصٍّ حرّ في أيّ درجة، ولا استنتاجٌ من أعلام المريض.
    const bRevBranch = branchId ? sql` AND e.branch_id = ${branchId}` : sql``;
    const bRevStart = rangeStart ? sql` AND e.created_at >= ${rangeStart}` : sql``;
    const bRevEnd = endExclusive ? sql` AND e.created_at < ${endExclusive}` : sql``;
    const revenueRowsRaw = await db.execute<{ bucket: string; total: string; neg: string }>(sql`
      SELECT CASE
               WHEN e.case_id IS NOT NULL AND c.case_type IS NOT NULL THEN c.case_type
               WHEN e.device_episode_id IS NOT NULL AND ec.case_type IS NOT NULL THEN ec.case_type
               WHEN e.source IN ('physio_pricing', 'session_backfill', 'new_service')
                 THEN 'physiotherapy'
               WHEN e.source IN ('assign_manufacturing', 'maintenance') THEN 'legacy_devices'
               ELSE 'unclassified'
             END AS bucket,
             COALESCE(SUM(e.amount), 0)::bigint AS total,
             COALESCE(SUM(e.amount) FILTER (WHERE e.amount < 0), 0)::bigint AS neg
        FROM cost_entries e
        LEFT JOIN patient_cases c ON c.id = e.case_id
        LEFT JOIN patient_device_episodes pe ON pe.id = e.device_episode_id
        LEFT JOIN patient_cases ec ON ec.id = pe.case_id
       WHERE ${belongsToActivePatientSql("e")} AND e.source <> ${BALANCE_ONLY_COST_SOURCE}${bRevBranch}${bRevStart}${bRevEnd}
       GROUP BY 1
    `);
    const revenueByDept = (revenueRowsRaw.rows ?? []).map((r: any) => ({
      dept: String(r.bucket), total: String(r.total),
    }));
    const negOf = (k: string) => Number((revenueRowsRaw.rows ?? []).find((r: any) => String(r.bucket) === k)?.neg) || 0;
    const reductionsByDept = {
      prosthetic: negOf("prosthetic"), medical_support: negOf("medical_support"), physiotherapy: negOf("physiotherapy"),
      legacyDevicesUnsplit: negOf("legacy_devices"), unclassified: negOf("unclassified"),
    };
    const reductions = {
      total: Object.values(reductionsByDept).reduce((s, v) => s + v, 0),
      byDepartment: reductionsByDept,
    };

    // Expenses per section (NULL/legacy → shared).
    const expWhere = expenseConditions.length > 0 ? and(...expenseConditions) : sql`TRUE`;
    const expenseSectionRows = await db
      .select({ section: sql<string>`COALESCE(${expenses.section}, 'shared')`, total: sql<string>`COALESCE(SUM(${expenses.amount}), 0)` })
      .from(expenses)
      .where(expWhere)
      .groupBy(sql`COALESCE(${expenses.section}, 'shared')`);

    const pick = (rows: { bucket?: string; section?: string; total: string }[], key: string) =>
      Number(rows.find((r) => (r.bucket ?? r.section) === key)?.total) || 0;

    const byDept = (rows: { dept: string | null; total: string }[], dept: string) =>
      Number(rows.find((r) => r.dept === dept)?.total) || 0;

    const prostheticRevenue = byDept(revenueByDept, "prosthetic");
    const supportRevenue = byDept(revenueByDept, "medical_support");
    const physioRevenue = byDept(revenueByDept, "physiotherapy");
    //  مالُ أجهزةٍ **مؤكَّد** لم يُثبت نوعُه — قديمٌ بلا حالةٍ ولا حلقة.
    //  يُعرَض صفّاً مستقلاً ولا يُقسَّم بين الطرف والمسند بالتخمين.
    const legacyDevicesRevenue = byDept(revenueByDept, "legacy_devices");
    const prostheticPaid = byDept(paidByDept, "prosthetic");
    const supportPaid = byDept(paidByDept, "medical_support");
    const physioPaid = byDept(paidByDept, "physiotherapy");
    //  «الأجهزة» بالمعنى الذي كان يقوله `main` حرفاً: المُثبَتان + المؤكَّدُ
    //  غيرُ المقسَّم. فقيمةُ `bySection.devices` لا تتراجع بهذه المرحلة.
    const deviceRevenue = prostheticRevenue + supportRevenue + legacyDevicesRevenue;
    //  والمقبوضُ لا سلَّمَ له: `payments.case_id` مملوءةٌ منذ الطور الثالث،
    //  فتفصيلُه الثلاثيّ يجمع بالضبط ما كان `main` يعدّه «أجهزة» و«علاجاً».
    const devicePaid = prostheticPaid + supportPaid;
    // Any expense row whose section is neither 'prosthetic' nor 'physio'
    // (i.e. 'shared', NULL, or anything unexpected) reconciles into shared, so
    // device + physio + shared always equals totalExpenses exactly.
    const deviceExpenses = pick(expenseSectionRows, "prosthetic");
    const physioExpenses = pick(expenseSectionRows, "physio");
    const sharedExpenses = totalExpenses - deviceExpenses - physioExpenses;

    //  البواقي تُصالِح التفصيل مع الإجماليّ المرجعي إلى الدينار.
    const unclassified = {
      revenue: totalRevenue - deviceRevenue - physioRevenue,
      paid: totalPaid - devicePaid - physioPaid,
    };
    const byDepartment = {
      prosthetic: { revenue: prostheticRevenue, paid: prostheticPaid },
      medical_support: { revenue: supportRevenue, paid: supportPaid },
      physiotherapy: { revenue: physioRevenue, paid: physioPaid },
      /** مالُ أجهزةٍ مؤكَّد لم يُثبَت نوعُه — مبيعاتٌ فقط، وقديمٌ حصراً. */
      legacyDevicesUnsplit: { revenue: legacyDevicesRevenue },
      unclassified,
    };
    const summaryRollups = rollups(byDepartment);
    const expensesBySection = {
      devices: deviceExpenses, physio: physioExpenses, shared: sharedExpenses,
    };
    //  الشكلُ القديم يبقى مشتقّاً — كلُّ قارئٍ قائم يعمل بلا تعديل.
    const bySection = {
      devices: { revenue: deviceRevenue, paid: devicePaid, expenses: deviceExpenses },
      physio: { revenue: physioRevenue, paid: physioPaid, expenses: physioExpenses },
      shared: { expenses: sharedExpenses },
      unclassified,
    };

    // Compute effective date range. If user did not specify startDate, use
    // the earliest financial record date across payments and expenses
    // (filtered by branch) so the UI can show "from X to today, Y days".
    let effectiveStartDate: string | null = startDate ?? null;
    if (!effectiveStartDate) {
      //  **ولا دفعةَ محذوفٍ تُمدِّد نافذةَ التقرير الفعّال** (مراجعة
      //  ٢٠٢٦-٠٨-٢٤): مريضٌ حُذف قبل سنتين ودفعتُه هي الأقدم في الفرع كانت
      //  تجعل «من X إلى اليوم» يبدأ من تاريخٍ لا يخصّ أيّ ملفٍّ فعّال اليوم.
      const earliestPaymentCond: any[] = [belongsToActivePatientSql("payments")];
      if (branchId) earliestPaymentCond.push(eq(payments.branchId, branchId));
      const earliestExpenseCond = branchId ? [eq(expenses.branchId, branchId)] : [];
      const earliestPaymentQ = await db.select({ min: sql<string>`MIN(${payments.date})` })
        .from(payments).where(and(...earliestPaymentCond));
      const earliestExpenseQ = earliestExpenseCond.length > 0
        ? await db.select({ min: sql<string>`MIN(${expenses.expenseDate})` })
            .from(expenses).where(and(...earliestExpenseCond))
        : await db.select({ min: sql<string>`MIN(${expenses.expenseDate})` }).from(expenses);

      const candidates: string[] = [];
      const pMin = earliestPaymentQ[0]?.min;
      const eMin = earliestExpenseQ[0]?.min;
      if (pMin) candidates.push(new Date(pMin).toISOString().split("T")[0]);
      if (eMin) candidates.push(new Date(eMin).toISOString().split("T")[0]);
      if (candidates.length > 0) {
        candidates.sort();
        effectiveStartDate = candidates[0];
      }
    }

    const effectiveEndDate = endDate ?? new Date().toISOString().split("T")[0];

    let daysInRange = 0;
    if (effectiveStartDate) {
      const start = new Date(effectiveStartDate);
      const end = new Date(effectiveEndDate);
      const msPerDay = 24 * 60 * 60 * 1000;
      daysInRange = Math.max(1, Math.floor((end.getTime() - start.getTime()) / msPerDay) + 1);
    }

    // الديون المستحقة — a stock, not a flow: what all patients still owe now.
    //  ══ البند ١٦ (§4.bf) ══ «الديون» = مجموعُ ما على المدينين وحدهم — يطابق قائمةَ المدينين حرفاً؛ وكان صافياً
    //  (الكلفةُ − المدفوع) فيطرح رصيدَ مَن دفع زيادةً من ديون غيره صامتاً. والزيادةُ رقمُها المستقلّ «أرصدةٌ للمرضى».
    const totalRemaining = balances.reduce((s, b) => s + Math.max(0, owedOf(b)), 0);
    const totalCredits = balances.reduce((s, b) => s + Math.max(0, b.paid - b.cost), 0);
    const totalUnattended = balances.reduce((s, b) => s + b.unattended, 0);
    // الصافي — the cash view the owner asked for (وارد − مصاريف), matching the
    // daily financial report exactly.
    const netProfit = totalPaid - totalExpenses;
    // نسبة التحصيل — lifetime collected ÷ lifetime sold, so it reads as the
    // clinic's overall collection health and never exceeds sense when a
    // narrow period collects old debts.
    const collectionRate = lifetimeCost > 0 ? Math.round((lifetimePaid / lifetimeCost) * 100) : 0;

    return {
      totalRevenue,
      totalPaid,
      totalRemaining,
      totalCredits,
      totalUnattended,
      totalExpenses,
      netProfit,
      collectionRate,
      effectiveStartDate,
      effectiveEndDate,
      daysInRange,
      byDepartment,
      rollups: summaryRollups,
      expensesBySection,
      reductions,
      bySection,
    };
  }

  // Daily cash summary for the accountant's PDF export.
  // Computes today's revenue, expenses, net, plus a recursive carry-forward
  // of the cash position from prior days (yesterday's closing = sum of all
  // prior payments minus sum of all prior expenses for the branch).
  async getDailyCashSummary(date: string, branchId?: number): Promise<{
    date: string;
    branchId: number | null;
    todayRevenue: number;
    todayExpenses: number;
    todayNet: number;
    yesterdayClosing: number;
    todayClosing: number;
    revenueByService: { type: string; amount: number }[];
    expensesByCategory: { category: string; amount: number }[];
    otherSubcategoryBreakdown: { subcategory: string; amount: number }[];
  }> {
    // Day boundaries in BAGHDAD time (+03:00). The payments table stores a
    // timestamp; using UTC midnight here would skip the first 3 hours of
    // each Baghdad-local day (00:00–03:00 Baghdad = 21:00–00:00 UTC the day
    // before) and double-count the last 3 hours of yesterday. By anchoring
    // to Baghdad we get exactly the calendar day the user typed.
    const dayStart = new Date(`${date}T00:00:00+03:00`);
    const dayEnd = new Date(`${date}T23:59:59.999+03:00`);
    //  **نقطةُ خنقٍ واحدة**: كلُّ استعلامات الدفعات الأربعة أدناه (اليوم ·
    //  ما قبله للترحيل · التوزيع بالنوع) تشترك في `branchFilter` نفسِه، فلا
    //  ينسى أحدُها تصفيةَ المحذوف بينما يتذكّرها غيرُه (مراجعة ٢٠٢٦-٠٨-٢٤).
    const branchFilter = and(
      belongsToActivePatientSql("payments"),
      branchId ? eq(payments.branchId, branchId) : sql`TRUE`,
    );
    const expBranchFilter = branchId ? eq(expenses.branchId, branchId) : sql`TRUE`;

    // Today's total payments
    const todayPaymentsQ = await db
      .select({ total: sql<string>`COALESCE(SUM(${payments.amount}), 0)` })
      .from(payments)
      .where(and(branchFilter, gte(payments.date, dayStart), lte(payments.date, dayEnd)));
    const todayRevenue = Number(todayPaymentsQ[0]?.total) || 0;

    // Today's total expenses (compare on text date column)
    const todayExpensesQ = await db
      .select({ total: sql<string>`COALESCE(SUM(${expenses.amount}), 0)` })
      .from(expenses)
      .where(and(expBranchFilter, eq(expenses.expenseDate, date)));
    const todayExpenses = Number(todayExpensesQ[0]?.total) || 0;

    // Sum of all payments BEFORE today (carry-forward base)
    const priorPaymentsQ = await db
      .select({ total: sql<string>`COALESCE(SUM(${payments.amount}), 0)` })
      .from(payments)
      .where(and(branchFilter, sql`${payments.date} < ${dayStart}`));
    const priorRevenue = Number(priorPaymentsQ[0]?.total) || 0;

    // Sum of all expenses BEFORE today
    const priorExpensesQ = await db
      .select({ total: sql<string>`COALESCE(SUM(${expenses.amount}), 0)` })
      .from(expenses)
      .where(and(expBranchFilter, sql`${expenses.expenseDate} < ${date}`));
    const priorExpenses = Number(priorExpensesQ[0]?.total) || 0;

    const yesterdayClosing = priorRevenue - priorExpenses;
    const todayNet = todayRevenue - todayExpenses;
    const todayClosing = yesterdayClosing + todayNet;

    // Today's revenue grouped by treatment type
    const revenueByServiceQ = await db
      .select({
        type: sql<string>`COALESCE(${payments.paymentTreatmentType}, 'غير محدد')`,
        amount: sql<string>`COALESCE(SUM(${payments.amount}), 0)`,
      })
      .from(payments)
      .where(and(branchFilter, gte(payments.date, dayStart), lte(payments.date, dayEnd)))
      .groupBy(payments.paymentTreatmentType);
    const revenueByService = revenueByServiceQ
      .map((r) => ({ type: r.type, amount: Number(r.amount) || 0 }))
      .filter((r) => r.amount > 0);

    // Today's expenses grouped by category + subcategory.
    // The PDF / dashboard collapses to category total but expands the
    // "other" bucket into a per-subcategory breakdown so accountants don't
    // lose visibility on what "أخرى" actually covered.
    const expensesByCategoryQ = await db
      .select({
        category: sql<string>`COALESCE(${expenses.category}, 'other')`,
        subcategory: expenses.subcategory,
        amount: sql<string>`COALESCE(SUM(${expenses.amount}), 0)`,
      })
      .from(expenses)
      .where(and(expBranchFilter, eq(expenses.expenseDate, date)))
      .groupBy(expenses.category, expenses.subcategory);

    // Aggregate to one row per category for the totals display.
    const categoryTotals = new Map<string, number>();
    // And a separate sub-breakdown ONLY for "other" so the PDF can expand it.
    const otherBreakdown: { subcategory: string; amount: number }[] = [];
    for (const r of expensesByCategoryQ) {
      const amt = Number(r.amount) || 0;
      if (amt <= 0) continue;
      categoryTotals.set(r.category, (categoryTotals.get(r.category) ?? 0) + amt);
      if (r.category === "other") {
        otherBreakdown.push({
          subcategory: (r.subcategory ?? "غير مُصنَّف").trim() || "غير مُصنَّف",
          amount: amt,
        });
      }
    }
    const expensesByCategory = Array.from(categoryTotals.entries()).map(
      ([category, amount]) => ({ category, amount })
    );
    // Sort subcategories within "other" by amount descending so the largest
    // mystery expenses bubble to the top.
    otherBreakdown.sort((a, b) => b.amount - a.amount);

    return {
      date,
      branchId: branchId ?? null,
      todayRevenue,
      todayExpenses,
      todayNet,
      yesterdayClosing,
      todayClosing,
      revenueByService,
      expensesByCategory,
      otherSubcategoryBreakdown: otherBreakdown,
    };
  }

  async getAllPayments(branchId?: number, startDate?: string, endDate?: string): Promise<Payment[]> {
    const conditions: any[] = [belongsToActivePatientSql("payments")];
    if (branchId) conditions.push(eq(payments.branchId, branchId));
    //  البند ١٣ (§4.bd): يوما الطرفين **بتوقيت بغداد وشاملان** — كان `lte(منتصفَ ليل UTC ليوم النهاية)` فيسقط يومُ النهاية كلُّه.
    const b = baghdadDayBounds(startDate, endDate);
    if (b.start) conditions.push(gte(payments.date, b.start));
    if (b.endExclusive) conditions.push(sql`${payments.date} < ${b.endExclusive}`);

    //  الشرطُ الأوّل قائمٌ دائماً (تصفيةُ المحذوف)، فلا فرعَ «بلا شروط».
    return await db.select().from(payments).where(and(...conditions)).orderBy(desc(payments.date));
  }

  async getAllVisits(branchId?: number, startDate?: string, endDate?: string): Promise<Visit[]> {
    const conditions = [isNull(visits.deletedAt), belongsToActivePatientSql("visits")];
    if (branchId) conditions.push(eq(visits.branchId, branchId));
    const b = baghdadDayBounds(startDate, endDate);   // البند ١٣ — كالدفعات أعلاه
    if (b.start) conditions.push(gte(visits.visitDate, b.start));
    if (b.endExclusive) conditions.push(sql`${visits.visitDate} < ${b.endExclusive}`);

    return await db.select().from(visits).where(and(...conditions)).orderBy(desc(visits.visitDate));
  }

  // ======================= INVOICE METHODS =======================

  //  **والفواتيرُ خارج القوائم الفعّالة معه** (مراجعة ٢٠٢٦-٠٨-٢٤ — القسم ب):
  //  صفُّ الفاتورة يبقى كما هو، لكن قائمةَ المحاسبة النشِطة لا تحمل فاتورةَ
  //  ملفٍّ خرج من النظام — نفسُ القاعدة على الدفعة وقيد الكلفة.
  async getInvoices(branchId?: number, status?: string, patientId?: number, startDate?: string, endDate?: string, tx?: any): Promise<Invoice[]> {
    const conditions: any[] = [belongsToActivePatientSql("invoices")];
    if (branchId) conditions.push(eq(invoices.branchId, branchId));
    if (status) conditions.push(eq(invoices.status, status));
    if (patientId) conditions.push(eq(invoices.patientId, patientId));
    if (startDate) conditions.push(gte(invoices.invoiceDate, startDate));
    if (endDate) conditions.push(lte(invoices.invoiceDate, endDate));

    return await (tx ?? db).select().from(invoices).where(and(...conditions)).orderBy(desc(invoices.createdAt));
  }

  async getInvoiceById(id: number): Promise<Invoice | undefined> {
    const [invoice] = await db.select().from(invoices).where(eq(invoices.id, id));
    return invoice;
  }

  async createInvoice(insertInvoice: InsertInvoice, tx?: any): Promise<Invoice> {
    const [invoice] = await (tx ?? db).insert(invoices).values(insertInvoice).returning();
    return invoice;
  }

  async updateInvoice(id: number, invoice: Partial<InsertInvoice>, tx?: any): Promise<Invoice | undefined> {
    const [updated] = await (tx ?? db).update(invoices).set(invoice).where(eq(invoices.id, id)).returning();
    return updated;
  }

  async deleteInvoice(id: number, tx?: any): Promise<void> {
    await (tx ?? db).delete(invoices).where(eq(invoices.id, id));
  }

  async getNextInvoiceNumber(): Promise<string> {
    const today = new Date();
    const year = today.getFullYear();
    const month = String(today.getMonth() + 1).padStart(2, '0');
    
    // Get count of invoices this month
    const startOfMonth = `${year}-${month}-01`;
    const result = await db.select({ count: sql<number>`COUNT(*)::integer` })
      .from(invoices)
      .where(gte(invoices.invoiceDate, startOfMonth));
    
    const count = (result[0]?.count || 0) + 1;
    return `INV-${year}${month}-${String(count).padStart(4, '0')}`;
  }

  // Invoice Items
  async getInvoiceItems(invoiceId: number): Promise<InvoiceItem[]> {
    return await db.select().from(invoiceItems).where(eq(invoiceItems.invoiceId, invoiceId));
  }

  // Bulk variant — fetches every item for the given set of invoices in
  // one query, used by the invoice list to display a service summary
  // per row without an N+1 storm.
  async getInvoiceItemsForInvoices(invoiceIds: number[]): Promise<InvoiceItem[]> {
    if (invoiceIds.length === 0) return [];
    return await db
      .select()
      .from(invoiceItems)
      .where(inArray(invoiceItems.invoiceId, invoiceIds));
  }

  async createInvoiceItem(item: InsertInvoiceItem, tx?: any): Promise<InvoiceItem> {
    const [created] = await (tx ?? db).insert(invoiceItems).values(item).returning();
    return created;
  }

  async deleteInvoiceItems(invoiceId: number, tx?: any): Promise<void> {
    await (tx ?? db).delete(invoiceItems).where(eq(invoiceItems.invoiceId, invoiceId));
  }

  // Invoice Stats
  async getInvoiceStats(branchId?: number, startDate?: string, endDate?: string): Promise<{
    totalInvoices: number;
    totalAmount: number;
    paidAmount: number;
    pendingAmount: number;
  }> {
    //  **ونفسُ التصفية على إحصاء الفواتير** — يقرأها التقريرُ الشهريّ للمساعد
    //  الذكيّ (`ai/monthly_report.ts`) أيضاً، فانحرافُها هنا ينحرف هناك.
    const conditions: any[] = [belongsToActivePatientSql("invoices")];
    if (branchId) conditions.push(eq(invoices.branchId, branchId));
    if (startDate) conditions.push(gte(invoices.invoiceDate, startDate));
    if (endDate) conditions.push(lte(invoices.invoiceDate, endDate));

    const query = await db.select({
      totalInvoices: sql<number>`COUNT(*)::integer`,
      totalAmount: sql<number>`COALESCE(SUM(${invoices.total}), 0)::integer`,
      paidAmount: sql<number>`COALESCE(SUM(${invoices.paidAmount}), 0)::integer`
    }).from(invoices).where(and(...conditions));

    const result = query[0] || { totalInvoices: 0, totalAmount: 0, paidAmount: 0 };
    
    return {
      totalInvoices: result.totalInvoices,
      totalAmount: result.totalAmount,
      paidAmount: result.paidAmount,
      pendingAmount: result.totalAmount - result.paidAmount
    };
  }

  // System Settings
  async getSystemSetting(key: string): Promise<string | undefined> {
    const [setting] = await db.select().from(systemSettings).where(eq(systemSettings.settingKey, key));
    return setting?.settingValue;
  }

  async setSystemSetting(key: string, value: string): Promise<SystemSetting> {
    // Upsert - update if exists, insert if not
    const existing = await this.getSystemSetting(key);
    if (existing !== undefined) {
      const [updated] = await db.update(systemSettings)
        .set({ settingValue: value, updatedAt: new Date() })
        .where(eq(systemSettings.settingKey, key))
        .returning();
      return updated;
    } else {
      const [created] = await db.insert(systemSettings)
        .values({ settingKey: key, settingValue: value })
        .returning();
      return created;
    }
  }

  async getAllSystemSettings(): Promise<SystemSetting[]> {
    return await db.select().from(systemSettings);
  }

  // Branch Passwords
  async getBranchPassword(branchId: number): Promise<string | undefined> {
    const [record] = await db.select().from(branchPasswords).where(eq(branchPasswords.branchId, branchId));
    return record?.password;
  }

  async setBranchPassword(branchId: number, password: string): Promise<BranchPassword> {
    // Upsert - update if exists, insert if not
    const existing = await this.getBranchPassword(branchId);
    if (existing !== undefined) {
      const [updated] = await db.update(branchPasswords)
        .set({ password, updatedAt: new Date() })
        .where(eq(branchPasswords.branchId, branchId))
        .returning();
      return updated;
    } else {
      const [created] = await db.insert(branchPasswords)
        .values({ branchId, password })
        .returning();
      return created;
    }
  }

  async getAllBranchPasswords(): Promise<BranchPassword[]> {
    return await db.select().from(branchPasswords);
  }

  // Branch Management
  async deleteBranch(id: number): Promise<{ success: boolean; error?: string }> {
    // Check if branch has patients
    const patientCount = await this.getBranchPatientCount(id);
    if (patientCount > 0) {
      return { success: false, error: `الفرع يحتوي على ${patientCount} مريض. يرجى نقل أو حذف المرضى أولاً` };
    }

    // Delete related records first
    await db.delete(branchPasswords).where(eq(branchPasswords.branchId, id));
    await db.delete(branchSettings).where(eq(branchSettings.branchId, id));
    await db.delete(expenses).where(eq(expenses.branchId, id));
    await db.delete(invoices).where(eq(invoices.branchId, id));
    await db.delete(installmentPlans).where(eq(installmentPlans.branchId, id));
    await db.delete(customStats).where(eq(customStats.branchId, id));
    
    // Delete the branch
    await db.delete(branches).where(eq(branches.id, id));
    return { success: true };
  }

  async getBranchPatientCount(branchId: number): Promise<number> {
    const result = await db.select({ count: sql<number>`count(*)` })
      .from(patients)
      .where(and(eq(patients.branchId, branchId), activePatientDrizzle()));
    return Number(result[0]?.count || 0);
  }

  // Branch Settings
  async getBranchSettings(branchId: number): Promise<BranchSetting | undefined> {
    const [settings] = await db.select().from(branchSettings).where(eq(branchSettings.branchId, branchId));
    return settings;
  }

  async getAllBranchSettings(): Promise<BranchSetting[]> {
    return await db.select().from(branchSettings);
  }

  async setBranchSettings(branchId: number, settings: Partial<InsertBranchSetting>): Promise<BranchSetting> {
    const existing = await this.getBranchSettings(branchId);
    if (existing) {
      const [updated] = await db.update(branchSettings)
        .set({ ...settings, updatedAt: new Date() })
        .where(eq(branchSettings.branchId, branchId))
        .returning();
      return updated;
    } else {
      const [created] = await db.insert(branchSettings)
        .values({ branchId, ...settings })
        .returning();
      return created;
    }
  }

  // System Users
  async getSystemUsers(): Promise<SystemUser[]> {
    return await db.select().from(systemUsers).orderBy(desc(systemUsers.createdAt));
  }

  async getSystemUser(id: number): Promise<SystemUser | undefined> {
    const [user] = await db.select().from(systemUsers).where(eq(systemUsers.id, id));
    return user;
  }

  async getSystemUserByUsername(username: string): Promise<SystemUser | undefined> {
    const [user] = await db.select().from(systemUsers).where(eq(systemUsers.username, username.toLowerCase()));
    return user;
  }

  async createSystemUser(user: InsertSystemUser): Promise<SystemUser> {
    const [created] = await db.insert(systemUsers).values({
      ...user,
      username: user.username.toLowerCase()
    }).returning();
    return created;
  }

  async updateSystemUser(id: number, user: Partial<InsertSystemUser>): Promise<SystemUser | undefined> {
    const updateData: any = { ...user, updatedAt: new Date() };
    if (user.username) {
      updateData.username = user.username.toLowerCase();
    }
    const [updated] = await db.update(systemUsers)
      .set(updateData)
      .where(eq(systemUsers.id, id))
      .returning();
    return updated;
  }

  async deleteSystemUser(id: number): Promise<void> {
    await db.delete(systemUsers).where(eq(systemUsers.id, id));
  }

  async getTreatmentPlans(patientId: number): Promise<TreatmentPlan[]> {
    return await db.select().from(treatmentPlans)
      .where(eq(treatmentPlans.patientId, patientId))
      .orderBy(desc(treatmentPlans.createdAt));
  }

  async createTreatmentPlan(plan: InsertTreatmentPlan): Promise<TreatmentPlan> {
    const [created] = await db.insert(treatmentPlans).values(plan).returning();
    return created;
  }

  async updateTreatmentPlan(id: number, plan: Partial<InsertTreatmentPlan>): Promise<TreatmentPlan> {
    const [updated] = await db.update(treatmentPlans)
      .set({ ...plan, updatedAt: new Date() })
      .where(eq(treatmentPlans.id, id))
      .returning();
    return updated;
  }

  async deleteTreatmentPlan(id: number): Promise<void> {
    await db.delete(treatmentPlans).where(eq(treatmentPlans.id, id));
  }

  // Surveys
  async getSurveyTemplates(): Promise<SurveyTemplate[]> {
    return await db.select().from(surveyTemplates).where(eq(surveyTemplates.isActive, true));
  }

  async getSurveyTemplate(id: number): Promise<SurveyTemplate | undefined> {
    const [template] = await db.select().from(surveyTemplates).where(eq(surveyTemplates.id, id));
    return template;
  }

  async createSurveyTemplate(template: InsertSurveyTemplate): Promise<SurveyTemplate> {
    const [created] = await db.insert(surveyTemplates).values(template).returning();
    return created;
  }

  async getSurveyQuestions(templateId: number): Promise<SurveyQuestion[]> {
    return await db.select().from(surveyQuestions)
      .where(eq(surveyQuestions.templateId, templateId))
      .orderBy(surveyQuestions.questionOrder);
  }

  async createSurveyQuestion(question: InsertSurveyQuestion): Promise<SurveyQuestion> {
    const [created] = await db.insert(surveyQuestions).values(question).returning();
    return created;
  }

  // Carries the patient's name on the row. Without it the surveys page had to
  // download EVERY patient (with all their visits and payments) just to turn
  // an id into a name — the single reason that page was slow to open.
  async getSurveyResponses(branchId?: number): Promise<(SurveyResponse & { patientName: string | null })[]> {
    const branchClause = branchId ? eq(surveyResponses.branchId, branchId) : sql`TRUE`;
    return await db
      .select({
        id: surveyResponses.id,
        templateId: surveyResponses.templateId,
        patientId: surveyResponses.patientId,
        branchId: surveyResponses.branchId,
        surveyorId: surveyResponses.surveyorId,
        surveyorName: surveyResponses.surveyorName,
        totalScore: surveyResponses.totalScore,
        maxScore: surveyResponses.maxScore,
        percentage: surveyResponses.percentage,
        notes: surveyResponses.notes,
        completedAt: surveyResponses.completedAt,
        patientName: patients.name,
      })
      .from(surveyResponses)
      .leftJoin(patients, eq(patients.id, surveyResponses.patientId))
      //  المحذوفُ يخرج، والاستبيانُ بلا مريضٍ يبقى: في `LEFT JOIN` بلا
      //  مطابقةٍ يكون `deleted_at` فارغاً فيمرّ الشرطُ — وهو المقصود.
      .where(and(branchClause, activePatientDrizzle()))
      .orderBy(desc(surveyResponses.completedAt));
  }

  async getSurveyResponsesByPatient(patientId: number): Promise<SurveyResponse[]> {
    return await db.select().from(surveyResponses)
      .where(eq(surveyResponses.patientId, patientId))
      .orderBy(desc(surveyResponses.completedAt));
  }

  async createSurveyResponse(response: InsertSurveyResponse): Promise<SurveyResponse> {
    const [created] = await db.insert(surveyResponses).values(response).returning();
    return created;
  }

  async getSurveyResponse(id: number): Promise<SurveyResponse | undefined> {
    const [row] = await db.select().from(surveyResponses).where(eq(surveyResponses.id, id));
    return row;
  }

  async getSurveyAnswers(responseId: number): Promise<SurveyAnswer[]> {
    return await db.select().from(surveyAnswers).where(eq(surveyAnswers.responseId, responseId));
  }

  async createSurveyAnswer(answer: InsertSurveyAnswer): Promise<SurveyAnswer> {
    const [created] = await db.insert(surveyAnswers).values(answer).returning();
    return created;
  }

  // ==================== Vendors / Suppliers ====================

  async getVendors(activeOnly: boolean = true): Promise<Vendor[]> {
    if (activeOnly) {
      return await db.select().from(vendors).where(eq(vendors.isActive, true)).orderBy(vendors.name);
    }
    return await db.select().from(vendors).orderBy(vendors.name);
  }

  async getVendorById(id: number): Promise<Vendor | undefined> {
    const [vendor] = await db.select().from(vendors).where(eq(vendors.id, id));
    return vendor;
  }

  async createVendor(vendor: InsertVendor): Promise<Vendor> {
    const [created] = await db.insert(vendors).values(vendor).returning();
    return created;
  }

  async updateVendor(id: number, vendor: Partial<InsertVendor>): Promise<Vendor | undefined> {
    const [updated] = await db
      .update(vendors)
      .set({ ...vendor, updatedAt: new Date() })
      .where(eq(vendors.id, id))
      .returning();
    return updated;
  }

  async deactivateVendor(id: number): Promise<void> {
    // Soft-delete: never hard-delete vendors that have purchases tied to them.
    await db.update(vendors).set({ isActive: false, updatedAt: new Date() }).where(eq(vendors.id, id));
  }

  // ==================== Purchases ====================

  async getPurchases(
    branchId?: number,
    vendorId?: number,
    status?: string,
    startDate?: string,
    endDate?: string
  ): Promise<Purchase[]> {
    const conditions = [];
    if (branchId) conditions.push(eq(purchases.branchId, branchId));
    if (vendorId) conditions.push(eq(purchases.vendorId, vendorId));
    if (status) conditions.push(eq(purchases.status, status));
    if (startDate) conditions.push(gte(purchases.purchaseDate, startDate));
    if (endDate) conditions.push(lte(purchases.purchaseDate, endDate));

    if (conditions.length > 0) {
      return await db.select().from(purchases).where(and(...conditions)).orderBy(desc(purchases.purchaseDate));
    }
    return await db.select().from(purchases).orderBy(desc(purchases.purchaseDate));
  }

  async getPurchaseById(id: number): Promise<Purchase | undefined> {
    const [p] = await db.select().from(purchases).where(eq(purchases.id, id));
    return p;
  }

  async createPurchase(
    purchase: InsertPurchase & { purchaseNumber?: string; createdBy?: string | null }
  ): Promise<Purchase> {
    const purchaseNumber = purchase.purchaseNumber || (await this.getNextPurchaseNumber());
    // For cash purchases the paid amount equals total; for credit it starts at 0.
    const isCredit = (purchase.paymentMethod ?? "credit") === "credit";
    const initialPaid = isCredit ? 0 : purchase.totalAmount;
    const initialStatus = isCredit ? "pending" : "paid";

    const [created] = await db
      .insert(purchases)
      .values({
        ...purchase,
        purchaseNumber,
        paidAmount: initialPaid,
        status: initialStatus,
      })
      .returning();
    return created;
  }

  async updatePurchase(id: number, purchase: Partial<InsertPurchase>): Promise<Purchase | undefined> {
    const [updated] = await db.update(purchases).set(purchase).where(eq(purchases.id, id)).returning();
    return updated;
  }

  async deletePurchase(id: number): Promise<void> {
    await db.delete(purchases).where(eq(purchases.id, id));
  }

  async getNextPurchaseNumber(): Promise<string> {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const result = await db.execute(sql`
      SELECT COUNT(*)::int AS cnt FROM purchases
      WHERE purchase_number LIKE ${`PUR-${year}${month}-%`}
    `);
    const cnt = (result.rows?.[0] as any)?.cnt ?? 0;
    return `PUR-${year}${month}-${String(cnt + 1).padStart(4, "0")}`;
  }

  // ==================== Anomaly decisions ====================

  // Records a decision (reviewed | not_error) on a specific anomaly source.
  // 'reviewed' soft-acknowledges and auto-expires after 30 days.
  // 'not_error' is a permanent suppression for that source record.
  async recordAnomalyDecision(decision: InsertAnomalyDecision): Promise<AnomalyDecision> {
    const expiresAt = decision.decision === "reviewed"
      ? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
      : null;
    const [created] = await db
      .insert(anomalyDecisions)
      .values({ ...decision, expiresAt })
      .returning();
    return created;
  }

  // Returns active decisions enriched with the user display name (for
  // the "قرارات سابقة" list under anomalies) so the UI doesn't have to
  // do an N+1 lookup just to render the row author.
  async getActiveAnomalyDecisionsWithDetails(branchId?: number): Promise<
    (AnomalyDecision & { userName: string | null })[]
  > {
    const now = new Date();
    const branchClause = branchId ? eq(anomalyDecisions.branchId, branchId) : sql`TRUE`;
    const rows = await db
      .select()
      .from(anomalyDecisions)
      .where(
        and(
          branchClause,
          or(
            sql`${anomalyDecisions.expiresAt} IS NULL`,
            sql`${anomalyDecisions.expiresAt} > ${now}`
          )
        )
      )
      .orderBy(desc(anomalyDecisions.createdAt));
    if (rows.length === 0) return [];
    const userIds = Array.from(new Set(rows.map((r) => r.userId).filter((x): x is number => !!x)));
    const userRows = userIds.length
      ? await db.select().from(systemUsers).where(inArray(systemUsers.id, userIds))
      : [];
    const userById = new Map(userRows.map((u) => [u.id, u.displayName]));
    return rows.map((r) => ({ ...r, userName: r.userId ? userById.get(r.userId) ?? null : null }));
  }

  // Removes a decision so the underlying anomaly resurfaces on next
  // detection. Branch-scoped: a non-admin can't delete a decision from
  // another branch (enforcedBranchId === null means admin, no scope).
  async deleteAnomalyDecision(id: number, enforcedBranchId: number | null): Promise<boolean> {
    const conditions = [eq(anomalyDecisions.id, id)];
    if (enforcedBranchId !== null) {
      conditions.push(eq(anomalyDecisions.branchId, enforcedBranchId));
    }
    const result = await db.delete(anomalyDecisions).where(and(...conditions)).returning();
    return result.length > 0;
  }

  // ==================== Follow-up call reminders ====================

  // Records a follow-up call outcome, marking the patient's current
  // stop-episode as handled (it disappears from the active reminder list).
  async createFollowUpCall(input: InsertFollowUpCall): Promise<FollowUpCall> {
    const [created] = await db.insert(followUpCalls).values(input).returning();
    return created;
  }

  // Handled-episode history, enriched with patient name + author name via
  // joins (no N+1). Branch-scoped: pass undefined for admin (all branches).
  async getFollowUpHistory(branchId?: number): Promise<
    (FollowUpCall & {
      patientName: string | null; patientCode: string | null; createdByName: string | null;
    })[]
  > {
    const branchClause = branchId ? eq(followUpCalls.branchId, branchId) : sql`TRUE`;
    return await db
      .select({
        id: followUpCalls.id,
        patientId: followUpCalls.patientId,
        branchId: followUpCalls.branchId,
        lastVisitAnchor: followUpCalls.lastVisitAnchor,
        outcomeNote: followUpCalls.outcomeNote,
        createdBy: followUpCalls.createdBy,
        createdAt: followUpCalls.createdAt,
        updatedAt: followUpCalls.updatedAt,
        patientName: patients.name,
        //  رمزُ المريض الحالي — الجدول موصولٌ أصلاً، فلا استعلامَ إضافي.
        patientCode: patients.patientCode,
        createdByName: systemUsers.displayName,
      })
      .from(followUpCalls)
      .leftJoin(patients, eq(patients.id, followUpCalls.patientId))
      .leftJoin(systemUsers, eq(systemUsers.id, followUpCalls.createdBy))
      .where(and(branchClause, activePatientDrizzle()))
      .orderBy(desc(followUpCalls.createdAt));
  }

  // Edits a saved outcome note. Branch-scoped: enforcedBranchId === null
  // means admin (no scope). Returns the updated row or null if out of scope.
  async updateFollowUpNote(
    id: number,
    outcomeNote: string,
    enforcedBranchId: number | null
  ): Promise<FollowUpCall | null> {
    const conditions = [eq(followUpCalls.id, id)];
    if (enforcedBranchId !== null) {
      conditions.push(eq(followUpCalls.branchId, enforcedBranchId));
    }
    const [updated] = await db
      .update(followUpCalls)
      .set({ outcomeNote, updatedAt: new Date() })
      .where(and(...conditions))
      .returning();
    return updated ?? null;
  }

  // Deletes a handled record so the reminder re-arms (the patient reappears
  // in the active list if still stopped). Branch-scoped like the update.
  async deleteFollowUpCall(id: number, enforcedBranchId: number | null): Promise<boolean> {
    const conditions = [eq(followUpCalls.id, id)];
    if (enforcedBranchId !== null) {
      conditions.push(eq(followUpCalls.branchId, enforcedBranchId));
    }
    const result = await db.delete(followUpCalls).where(and(...conditions)).returning();
    return result.length > 0;
  }

  // Returns the set of anomaly source IDs that should be suppressed for the
  // current user's branch. Excludes 'reviewed' decisions whose 30-day expiry
  // has lapsed.
  async getActiveAnomalyDecisions(branchId?: number): Promise<AnomalyDecision[]> {
    const now = new Date();
    const branchClause = branchId ? eq(anomalyDecisions.branchId, branchId) : sql`TRUE`;
    return await db
      .select()
      .from(anomalyDecisions)
      .where(
        and(
          branchClause,
          // Either the decision never expires (not_error → expiresAt IS NULL)
          // OR it's still within its expiry window.
          or(
            sql`${anomalyDecisions.expiresAt} IS NULL`,
            sql`${anomalyDecisions.expiresAt} > ${now}`
          )
        )
      );
  }

  // ==================== Employee accuracy ====================

  // Aggregates per-user activity over a window. Combines two data
  // sources: the createdBy text on entity rows (gives raw counts +
  // money totals) and audit_log (gives edits, deletes, login activity,
  // and anomaly involvement). Returns one row per known system user
  // plus an aggregate "غير معروف" bucket for legacy data.
  async getEmployeeAccuracy(params: {
    branchId?: number;
    startDate: string;
    endDate: string;
  }): Promise<EmployeeAccuracyRow[]> {
    const { branchId, startDate, endDate } = params;
    const startTs = new Date(`${startDate}T00:00:00+03:00`);
    const endTs = new Date(`${endDate}T23:59:59.999+03:00`);

    const targets = await this.getPerformanceTargets();

    const [
      expenseRows,
      invoiceRows,
      purchaseRows,
      anomalyDecisionRows,
      auditRows,
      followUpRows,
    ] = await Promise.all([
      this.getExpenses(branchId, startDate, endDate),
      this.getInvoices(branchId, undefined, undefined, startDate, endDate),
      this.getPurchases(branchId, undefined, undefined, startDate, endDate),
      db
        .select()
        .from(anomalyDecisions)
        .where(
          and(
            branchId ? eq(anomalyDecisions.branchId, branchId) : sql`TRUE`,
            gte(anomalyDecisions.createdAt, startTs),
            lte(anomalyDecisions.createdAt, endTs)
          )
        ),
      // Audit rows over the same window. The existing audit_log
      // schema uses entityType (not resourceType) and tracks every
      // accounting mutation already; we just consume it. entityId lets
      // us follow patient-create events to check data completeness.
      db
        .select({
          userId: auditLog.userId,
          action: auditLog.action,
          entityType: auditLog.entityType,
          entityId: auditLog.entityId,
          createdAt: auditLog.createdAt,
        })
        .from(auditLog)
        .where(
          and(
            branchId ? eq(auditLog.branchId, branchId) : sql`TRUE`,
            gte(auditLog.createdAt, startTs),
            lte(auditLog.createdAt, endTs)
          )
        ),
      // Follow-up calls logged in the window, per employee.
      db
        .select({
          createdBy: followUpCalls.createdBy,
          count: sql<number>`COUNT(*)::int`,
        })
        .from(followUpCalls)
        .where(
          and(
            branchId ? eq(followUpCalls.branchId, branchId) : sql`TRUE`,
            gte(followUpCalls.createdAt, startTs),
            lte(followUpCalls.createdAt, endTs)
          )
        )
        .groupBy(followUpCalls.createdBy),
    ]);

    // Per-user follow-up counts keyed by stringified user id.
    const followUpsByUser = new Map<string, number>(
      followUpRows.map((r) => [String(r.createdBy ?? "unknown"), Number(r.count)])
    );

    // Distinct active Baghdad days + patient IDs created, per user.
    const activeDaysByUser = new Map<string, Set<string>>();
    const patientIdsByUser = new Map<string, number[]>();
    const baghdadDay = (ts: Date | string | null): string | null =>
      ts ? new Date(ts).toLocaleDateString("en-CA", { timeZone: "Asia/Baghdad" }) : null;

    // Bucket by createdBy text key. The new createdBy convention is
    // stringified system_users.id; legacy "unknown" rows aggregate
    // together so they don't pollute the per-employee view.
    const buckets = new Map<string, EmployeeAccuracyAccum>();
    const get = (key: string) => {
      let b = buckets.get(key);
      if (!b) {
        b = {
          expenseCount: 0, expenseTotal: 0,
          invoiceCount: 0, invoiceTotal: 0,
          purchaseCount: 0, purchaseTotal: 0,
          patientCreateCount: 0,
          visitCreateCount: 0,
          paymentCreateCount: 0,
          anomalyDecisionsCount: 0,
          editCount: 0, deleteCount: 0,
          loginCount: 0, lastActivityAt: null,
        };
        buckets.set(key, b);
      }
      return b;
    };

    for (const e of expenseRows) {
      const b = get(e.createdBy ?? "unknown");
      b.expenseCount += 1;
      b.expenseTotal += e.amount;
    }
    for (const i of invoiceRows) {
      const b = get(i.createdBy ?? "unknown");
      b.invoiceCount += 1;
      b.invoiceTotal += i.total;
    }
    for (const p of purchaseRows) {
      const b = get(p.createdBy ?? "unknown");
      b.purchaseCount += 1;
      b.purchaseTotal += p.totalAmount;
    }
    for (const d of anomalyDecisionRows) {
      const b = get(String(d.userId ?? "unknown"));
      b.anomalyDecisionsCount += 1;
    }
    for (const a of auditRows) {
      const key = String(a.userId ?? "unknown");
      const b = get(key);
      if (a.action === "update") b.editCount += 1;
      else if (a.action === "delete") b.deleteCount += 1;
      else if (a.action === "login") b.loginCount += 1;
      else if (a.action === "create") {
        // Per-table counts (expense / invoice / purchase) come from
        // the createdBy text columns above. Patients, visits, and
        // payments have no createdBy column on their table, so we
        // count their create events from audit_log instead. This is
        // what makes reception staff (who create patients + visits
        // but don't touch finances) actually appear with non-zero
        // entries on the accuracy panel.
        if (a.entityType === "patient") {
          b.patientCreateCount += 1;
          const list = patientIdsByUser.get(key) ?? [];
          list.push(a.entityId);
          patientIdsByUser.set(key, list);
        }
        else if (a.entityType === "visit") b.visitCreateCount += 1;
        else if (a.entityType === "payment") b.paymentCreateCount += 1;
      }
      // Consistency: count distinct Baghdad calendar days the user was
      // active (any audited action, including logins).
      const day = baghdadDay(a.createdAt);
      if (day) {
        const set = activeDaysByUser.get(key) ?? new Set<string>();
        set.add(day);
        activeDaysByUser.set(key, set);
      }
      const ts = a.createdAt ? new Date(a.createdAt) : null;
      if (ts && (!b.lastActivityAt || ts > b.lastActivityAt)) {
        b.lastActivityAt = ts;
      }
    }

    // Data completeness: for every patient any employee created in the
    // window, check whether the core contact field (phone) is filled.
    // One query for all candidate patient IDs — no N+1.
    const allCreatedPatientIds = Array.from(patientIdsByUser.values()).flat();
    const phoneById = new Map<number, boolean>();
    if (allCreatedPatientIds.length > 0) {
      const patientRows = await db
        .select({ id: patients.id, phone: patients.phone })
        .from(patients)
        .where(inArray(patients.id, allCreatedPatientIds));
      for (const p of patientRows) {
        phoneById.set(p.id, !!(p.phone && p.phone.trim().length > 0));
      }
    }

    // Resolve display names. createdBy stores systemUsers.id as text
    // for new rows; older rows are "unknown" and get a generic label.
    const numericIds = Array.from(buckets.keys())
      .map((k) => Number(k))
      .filter((n) => Number.isFinite(n));
    // Fetch ALL active system users so we can list employees who have
    // zero activity in the window too — without this an inactive
    // accountant just disappears, which is the opposite of what an
    // admin needs (they specifically want to see who's not pulling
    // their weight). When admin scope is requested (no branchId)
    // we list everyone; otherwise pin to the requested branch.
    const allActiveUsers = await db
      .select()
      .from(systemUsers)
      .where(
        branchId
          ? and(eq(systemUsers.isActive, true), eq(systemUsers.branchId, branchId))
          : eq(systemUsers.isActive, true)
      );

    // Combine: union of (active users) ∪ (numeric IDs that appeared
    // in the activity data but might no longer be active). Each user
    // gets one bucket; missing ones default to all-zero.
    const allKeys = new Set<string>([
      ...allActiveUsers.map((u) => String(u.id)),
      ...buckets.keys(),
    ]);

    const numericIdsAll = Array.from(allKeys)
      .map((k) => Number(k))
      .filter((n) => Number.isFinite(n));
    const sysUsers = numericIdsAll.length
      ? await db.select().from(systemUsers).where(inArray(systemUsers.id, numericIdsAll))
      : [];
    const userById = new Map(sysUsers.map((u) => [u.id, u]));

    const aggBlank = {
      expenseCount: 0, expenseTotal: 0,
      invoiceCount: 0, invoiceTotal: 0,
      purchaseCount: 0, purchaseTotal: 0,
      patientCreateCount: 0,
      visitCreateCount: 0,
      paymentCreateCount: 0,
      anomalyDecisionsCount: 0,
      editCount: 0, deleteCount: 0,
      loginCount: 0, lastActivityAt: null as Date | null,
    };

    const noTarget: RoleTarget = { entriesTarget: 0, activeDaysTarget: 0, followUpsTarget: 0 };

    return Array.from(allKeys).map((createdBy) => {
      const agg = buckets.get(createdBy) ?? aggBlank;
      const numId = Number(createdBy);
      const sysUser = Number.isFinite(numId) ? userById.get(numId) : undefined;
      const role = sysUser?.role ?? null;

      const totalEntries = agg.expenseCount + agg.invoiceCount + agg.purchaseCount
        + agg.patientCreateCount + agg.visitCreateCount + agg.paymentCreateCount;

      const activeDays = activeDaysByUser.get(createdBy)?.size ?? 0;
      const followUpsCount = followUpsByUser.get(createdBy) ?? 0;
      const createdIds = patientIdsByUser.get(createdBy) ?? [];
      const patientsCreated = createdIds.length;
      const patientsComplete = createdIds.reduce((n, id) => n + (phoneById.get(id) ? 1 : 0), 0);

      // Target-based scoring against the employee's role. Unknown/legacy
      // rows and roles without a configured target fall back to no-target
      // (score 0 on target dimensions), which is correct — they carry no
      // reward signal.
      const target = (role && targets[role]) ? targets[role] : noTarget;
      const { score, breakdown } = computeScore(
        {
          entries: totalEntries,
          activeDays,
          followUpsCount,
          deleteCount: agg.deleteCount,
          patientsCreated,
          patientsComplete,
        },
        target
      );

      return {
        createdBy,
        displayName: sysUser?.displayName ?? (createdBy === "unknown" ? "غير معروف" : `#${createdBy}`),
        role,
        branchId: sysUser?.branchId ?? null,
        expenseCount: agg.expenseCount,
        expenseTotal: agg.expenseTotal,
        invoiceCount: agg.invoiceCount,
        invoiceTotal: agg.invoiceTotal,
        purchaseCount: agg.purchaseCount,
        purchaseTotal: agg.purchaseTotal,
        patientCreateCount: agg.patientCreateCount,
        visitCreateCount: agg.visitCreateCount,
        paymentCreateCount: agg.paymentCreateCount,
        totalEntries,
        anomalyDecisionsCount: agg.anomalyDecisionsCount,
        editCount: agg.editCount,
        deleteCount: agg.deleteCount,
        loginCount: agg.loginCount,
        activeDays,
        followUpsCount,
        patientsCreated,
        patientsComplete,
        lastActivityAt: agg.lastActivityAt ? agg.lastActivityAt.toISOString() : null,
        score,
        breakdown,
        target,
      };
    });
  }

  // ==================== Performance targets ====================

  // Per-role monthly targets used by the employee accuracy scoring. Stored
  // as a single JSON blob in system_settings, merged over sane defaults so a
  // newly added role always has a target.
  async getPerformanceTargets(): Promise<PerformanceTargets> {
    const raw = await this.getSystemSetting(PERFORMANCE_TARGETS_KEY);
    if (!raw) return mergeTargets(null);
    try {
      return mergeTargets(JSON.parse(raw));
    } catch {
      return mergeTargets(null);
    }
  }

  async setPerformanceTargets(targets: PerformanceTargets): Promise<PerformanceTargets> {
    const merged = mergeTargets(targets);
    await this.setSystemSetting(PERFORMANCE_TARGETS_KEY, JSON.stringify(merged));
    return merged;
  }

  // ==================== AI memory notes ====================

  async getAiMemoryNotes(branchId?: number, activeOnly = true): Promise<AiMemoryNote[]> {
    const conditions = [];
    if (activeOnly) conditions.push(eq(aiMemoryNotes.isActive, true));
    if (branchId !== undefined) {
      // Notes scoped to this branch OR global notes.
      conditions.push(or(
        eq(aiMemoryNotes.branchId, branchId),
        sql`${aiMemoryNotes.branchId} IS NULL`
      ));
    }
    if (conditions.length === 0) {
      return await db.select().from(aiMemoryNotes).orderBy(desc(aiMemoryNotes.updatedAt));
    }
    return await db.select().from(aiMemoryNotes).where(and(...conditions)).orderBy(desc(aiMemoryNotes.updatedAt));
  }

  async createAiMemoryNote(note: InsertAiMemoryNote): Promise<AiMemoryNote> {
    const [created] = await db.insert(aiMemoryNotes).values(note).returning();
    return created;
  }

  async updateAiMemoryNote(id: number, updates: Partial<InsertAiMemoryNote>): Promise<AiMemoryNote | undefined> {
    const [updated] = await db
      .update(aiMemoryNotes)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(aiMemoryNotes.id, id))
      .returning();
    return updated;
  }

  async deleteAiMemoryNote(id: number): Promise<void> {
    // Soft-delete via isActive so any historical decisions referencing the
    // note remain queryable.
    await db.update(aiMemoryNotes).set({ isActive: false, updatedAt: new Date() }).where(eq(aiMemoryNotes.id, id));
  }

  // Returns notes relevant to a given anomaly. Filters by scope so a
  // patient-related anomaly doesn't load expense-only notes, and by
  // branch so global notes always show but other-branch notes never do.
  async getRelevantAiNotesForAnomaly(params: {
    sourceType: "expense" | "invoice" | "patient";
    branchId: number;
    category?: string;
  }): Promise<AiMemoryNote[]> {
    const conditions = [
      eq(aiMemoryNotes.isActive, true),
      or(
        eq(aiMemoryNotes.scope, "general"),
        eq(aiMemoryNotes.scope, params.sourceType)
      ),
      or(
        sql`${aiMemoryNotes.branchId} IS NULL`,
        eq(aiMemoryNotes.branchId, params.branchId)
      ),
    ];
    if (params.category) {
      conditions.push(or(
        sql`${aiMemoryNotes.category} IS NULL`,
        eq(aiMemoryNotes.category, params.category)
      ));
    } else {
      conditions.push(sql`${aiMemoryNotes.category} IS NULL`);
    }
    return await db
      .select()
      .from(aiMemoryNotes)
      .where(and(...conditions))
      .orderBy(desc(aiMemoryNotes.updatedAt))
      .limit(8);
  }

  async getPurchasesSummary(
    branchId?: number,
    startDate?: string,
    endDate?: string
  ): Promise<{
    totalPurchases: number;
    totalPaid: number;
    totalOutstanding: number;
    purchaseCount: number;
  }> {
    const conditions = [];
    if (branchId) conditions.push(eq(purchases.branchId, branchId));
    if (startDate) conditions.push(gte(purchases.purchaseDate, startDate));
    if (endDate) conditions.push(lte(purchases.purchaseDate, endDate));

    const baseQuery = db
      .select({
        totalPurchases: sql<string>`COALESCE(SUM(${purchases.totalAmount}), 0)`,
        totalPaid: sql<string>`COALESCE(SUM(${purchases.paidAmount}), 0)`,
        purchaseCount: sql<string>`COUNT(*)`,
      })
      .from(purchases);

    const result = conditions.length > 0
      ? await baseQuery.where(and(...conditions))
      : await baseQuery;
    const row = result[0];
    const totalPurchases = Number(row?.totalPurchases) || 0;
    const totalPaid = Number(row?.totalPaid) || 0;
    return {
      totalPurchases,
      totalPaid,
      totalOutstanding: totalPurchases - totalPaid,
      purchaseCount: Number(row?.purchaseCount) || 0,
    };
  }
}

export const storage = new DatabaseStorage();
