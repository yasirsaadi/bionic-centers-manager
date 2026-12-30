import { paymentRowBody } from "./payments/request_body";
import { owedOf } from "@shared/physio_unattended";
import { BALANCE_ONLY_COST_SOURCE } from "@shared/cost_ledger";
import { reserveStaffLoginSlot, refundStaffLoginSlot, staffLoginKeys, clearStaffLoginLocks } from "./auth/staff_login_attempts";
import { STAFF_LOCK_MINUTES, STAFF_LOGIN_MAX_FAILURES, STAFF_ACCOUNT_SLOW_MESSAGE, STAFF_IP_LOCKED_MESSAGE, staffLoginFailedText, staffLoginLockedText } from "@shared/staff_login";
/** تجزئةٌ وهمية بكلفة الحقيقية (١٠) — يُقارن بها الاسمُ غيرُ الموجود فلا يفضحه زمنُ الردّ. */
const DUMMY_PASSWORD_HASH = "$2a$10$CwTycUXWue0Thq9StjUM0uJ8.1Pqx3uUe5bQe6u6dQ6m2yZ2rS4yW";
import { sortBranchesForDisplay } from "@shared/branch_order";
import type { Express } from "express";
import { diffPatientEdit, patientEditNote } from "./patients/patient_edit_audit";
import { ATTENDANCE_REASONS, visitReasonLabel } from "@shared/attendance";
import {
  parseReportRange, parseReportServices, scopeDepartmentMoney,
  enumerateReportDays, dayMoney, sumDailyRows, MAX_DAILY_BREAKDOWN_DAYS, NON_ATTENDANCE_VISIT_DETAILS, type DailyRow,
} from "@shared/daily_report_scope";
import { caseReopenNoticeMiddleware } from "./patient_cases/reopen_notice";
import { examQueuedNoticeMiddleware } from "./medical/exam_queued_notice";
import { lateCapNoticeMiddleware } from "./manufacturing/late_cap";
import { bigPaymentNoticeMiddleware } from "./payments/big_payment_notice";
import { paymentActorMiddleware } from "./payments/payment_actor";
import { noteSessionSeries, sessionSeriesMiddleware } from "./patient_portal/series_notice";
import { createServer, type Server } from "http";
import { storage, baghdadDayBounds } from "./storage";
import { db } from "./db";
import { canApproveProtocols } from "@shared/physio_protocols";
import { getSession as getBranchSession } from "./sessions_module/permissions";
import { sql, eq, and, or, isNull, desc, gte, lte, inArray } from "drizzle-orm";
import { api } from "@shared/routes";
import { PHYSIO_TREATMENT_TYPES, PHYSIO_RETIRED_TREATMENT_TYPES, retiredPhysioTypesIn, retiredTypeInEntries, RETIRED_TYPE_ERROR, physioEntryCost, mergePhysioPlan, describePhysioPlan, resolvePurchasedSessions } from "@shared/pricing";
import { isMedicalSpecialty, SPECIALTY_LABELS, patientDepartmentsLabel } from "@shared/medical";
import { patientProblemText } from "@shared/today_summary";
import { normalizePhone } from "@shared/phone";
import { canCorrectSalePrice } from "@shared/followup";
import { requestedItemLabel } from "@shared/prosthetic_parts";
import { nudgeDispatcher } from "./patient_notifications/dispatcher";
import { registerPatientCommunicationRoutes } from "./patient_contacts/routes";
import { registerPatientTelegramWebhook } from "./patient_telegram/webhook";
import { registerStaffTelegramRoutes } from "./staff_telegram/routes";
import { registerStaffInboxRoutes } from "./staff_inbox/routes";
import { registerWebPushRoutes } from "./web_push/routes";
import { registerLiveIncomeRoutes } from "./live_income/routes";
import { computeLiveIncome } from "./live_income/snapshot";
import { registerStaffGreetingRoutes } from "./staff_greeting/routes";
import { registerSidebarOrderRoutes } from "./sidebar_order/routes";
import { registerWeatherRoutes } from "./weather/routes";
import { registerPatientCardRoutes } from "./patient_card/routes";
import { registerPatientWhatsappRoutes } from "./patient_whatsapp/routes";
import { registerPatientPortalRoutes } from "./patient_portal/routes";
import { registerPatientBroadcastRoutes } from "./patient_portal/broadcast";
import { portalAppInstalledSql } from "./patient_portal/eligibility";
import { notePortalInvite, portalInviteMiddleware } from "./patient_portal/invite_notice";
import { notifyNewPatient, testAndLink, TELEGRAM_SETTINGS } from "./notifications/telegram";
import { ALL_TELEGRAM_RETIRED, TELEGRAM_RETIRED_MESSAGE } from "./telegram_retired";
import { notifyNewPatientRegistered } from "./staff_telegram/notify";
import { z } from "zod";
import { patients, branches, visits, payments, documents, patientCases, expenseCategories, EXPENSE_SECTIONS, insertCustomStatSchema, insertExpenseSchema, insertInstallmentPlanSchema, insertInvoiceSchema, insertInvoiceItemSchema, insertTreatmentPlanSchema, insertVendorSchema, insertPurchaseSchema, insertAiMemoryNoteSchema } from "@shared/schema";
import type { Patient, Payment, SystemUser } from "@shared/schema";
import { hasRole, onlyRoles, rolesOf, hasPhysioRole, normalizeRoles, isUserRole, writesPhysioExamByRole } from "@shared/user_roles";
import { accessibleBranchesOf, applyFreshUser } from "./auth/session_refresh";
import { supervisorRequestsForPatient } from "./supervisor_approvals/scope";
import { registerSupervisorApprovals } from "./supervisor_approvals/routes";
import { closedBranchIds, invalidateClosedBranches, BRANCH_CLOSED_MESSAGE } from "./branches/closure";
import { setupAuth, registerAuthRoutes, isAuthenticated } from "./replit_integrations/auth";
//  ══ تشخيصٌ مؤقّت (٢٠٢٦-٠٩-١٢) — تعليقُ كتابتين إداريَّتين إلى الأبد ══════
//  يُزال الملفّ والاستيرادُ معاً بعد تحديد مصدر التعليق. راجع
//  `server/diagnostics/request_timing.ts` لتفصيل ما يُسجَّل وما لا يُسجَّل.
import {
  diagPhase, diagRawArrivalMiddleware, diagRouteHandlerReached, diagSessionCompletedMiddleware,
} from "./diagnostics/request_timing";
import multer from "multer";
import path from "path";
import fs from "fs";
import bcrypt from "bcryptjs";
import { registerAccountingV2Routes } from "./accounting/routes";
import { registerSessionTrackingRoutes } from "./sessions_module/routes";
import { registerManufacturingRoutes } from "./manufacturing/routes";
import { registerLateCapRoutes } from "./manufacturing/late_cap_routes";
import { registerMedicalRoutes } from "./medical/routes";
import { caseDeviceSpecs } from "./medical/episode_prescription";
import { registerMedicalReviewRoutes } from "./medical_review/routes";
import { routeServiceToDoctorReview, classifyFromBody } from "./medical_review/routing";
import { registerDeviceEpisodeRoutes } from "./device_episodes/routes";
import { registerIntakeSheetRoutes } from "./intake_sheet/routes";
import { intakeSheetsFor } from "./intake_sheet/store";
import { invoiceDevicesFor } from "@shared/invoice_print";
import { registerPhysioSheetRoutes } from "./physio_sheet/routes";
import { registerPhysioDropoutRoutes } from "./reports/physio_dropouts";
import { registerNewPatientsReportRoutes } from "./reports/new_patients";
import { registerPhysioAttendanceRoutes } from "./reports/physio_attendance";
import { registerPatientRefundsReportRoutes } from "./reports/patient_refunds_report";
import { registerDebtsReportRoutes } from "./reports/debts_report";
import { registerTodaySummaryRoutes } from "./reports/today_summary";
import { registerPatientEditRulesRoutes, patientEditStateFor } from "./patients/edit_rules";
import { registerNewExamRequestRoutes } from "./patients/new_exam_request";
import { formatNumber, sameJsonMeaning, toEnglishDigits } from "@shared/digits";
import { SETTLE_PHYSIO_TAG, caseRemaining, settleAmountError } from "@shared/payment_settle";
import { RESTORE_NOT_AVAILABLE_ERROR, type RestorableDeletedPayment } from "@shared/payment_restore_sessions";
import { listRestorableDeletedSessions } from "./payments/restore_deleted_sessions";
import { applyEditLocks, dropDigitOnlyChanges, editLockMessage, lockedPatientFields } from "@shared/patient_edit_rules";
import { parseSharedPhone } from "@shared/shared_phone";
import { registerFollowupRoutes } from "./followup/routes";
import { registerPendingChargeRoutes } from "./pending_charges/routes";
import { registerCashBookRoutes } from "./cash_book/routes";
import { registerQiCardRoutes } from "./qi_cards/routes";
import { qiCardRequestGuard } from "./qi_cards/store";
import { registerMoneyCorrectionRoutes } from "./money_corrections/routes";
import { registerReserveWithdrawalRoutes, enableDecidedNotice } from "./reserve_withdrawals/routes";
import { registerPatientRefundRoutes, enableRefundDecidedNotice } from "./patient_refunds/routes";
import { registerHospitalRatioRoutes } from "./hospital_ratio/routes";
import { HOSPITAL_AUTO_ERROR, isAutoHospitalRow } from "@shared/hospital_ratio";
import { registerInstallmentRoutes } from "./installments/routes";
import { registerSidebarBadgeRoutes } from "./sidebar/badges";
import { registerApprovalEscalationRoutes } from "./approval_escalation/routes";
import { createPlanFromPaymentsTx, InstallmentError } from "./installments/store";
import { parseInstallmentInput, type InstallmentInput } from "@shared/installments";
import { registerPhysioProtocolRoutes } from "./physio_protocols/routes";
import { liveBroadcastMiddleware, registerLiveStream } from "./live/updates";
import { registerPhysioPlanRoutes } from "./physio_plans/routes";
import { registerPhysioExamReviewRoutes } from "./physio_exam_reviews/routes";
import { registerPhysioAgentRoutes } from "./physio_agent/routes";
import { registerPhysioExamDraftRoutes } from "./physio_exam_drafts/routes";
import { registerPhysioExamAttachmentRoutes } from "./physio_exam_attachments/routes";
import { registerPhysioAiAccessRoutes } from "./physio_ai_access/routes";
import { physioOfferingBranchIds, PlanError } from "./physio_plans/store";
import { createDocumentWithFile, getDocument, getDocumentFile, ALLOWED_MIME as DOCUMENT_MIME, MAX_BYTES as MAX_DOCUMENT_BYTES } from "./documents/files";
import { ownerDrawingsForPeriod } from "./cash_book/store";
import { RETIRED_EXPENSE_CATEGORIES, RETIRED_CATEGORY_ERROR, RESERVES_START, RESERVE_LABELS, reserveOfCategory } from "@shared/cash_book";
import { registerAdminReversalRoutes } from "./admin_reversal/routes";
import * as followupStore from "./followup/store";
import { caseNotBoughtByCase } from "./followup/case_not_bought";
import { registerDiscountRoutes, discountAuditNote } from "./discounts/routes";
import * as discountStore from "./discounts/store";
import {
  buildPatientSearch, hasTrigram, searchTieBreaker,
} from "./patient_search/sql";
import { patientActiveOnDate, patientActiveOnDateForService, patientActiveBetween, patientActiveBetweenForService, patientHasService, patientHasServiceAs, isPatientService, rangeBetweenSql } from "./patient_activity";
//  **المريضُ الفعّال — تعريفٌ واحد** (ترحيل ٠٦٨).
import { activePatientDrizzle, belongsToActivePatientSql } from "./patients/active_patient";
import { PATIENT_IN_TRASH_ERROR } from "@shared/patient_trash";
import { registerPatientTrashRoutes, trashActor } from "./patients/trash_routes";
import { registerPatientBranchAccessRoutes } from "./patients/branch_access_routes";
import {
  scopeReachesPatient, patientBranchIdsOf, scopeReachesPatientBranches,
  resolveActingBranchId, patientVisibleToScopeSql,
  adminMustChooseBranch, ADMIN_BRANCH_CHOICE_ERROR,
} from "./patients/branch_access";
import { softDeletePatient, TrashError } from "./patients/trash_store";
import { CaseDisposalBlockedError } from "./patient_cases/disposal";
import {
  previewCaseRemovalTx, closeCaseWithHistoryTx, closureAuditNote, CaseClosureError,
} from "./patient_cases/closure";
import {
  checkNameAvailability, PatientNameConflictError, PatientPhoneConflictError, type ActivePhoneHolderRow, loadPhoneSharing,
  PatientPhoneTrashConflictError,
} from "./patients/duplicate_guard";
import {
  executeNewService, journalNewServicePayments, normalizeEntries, NewServiceError,
  NEW_SERVICE_LABELS, NEW_SERVICE_REDIRECTS,
} from "./new_service/store";
import { newServiceDiscountRef } from "@shared/discount";
import { baghdadTodayYmd, checkVisitDate, mayBackdateVisits } from "@shared/visit_date";
import { isSameDaySessionType, SAME_DAY_SAME_TYPE, sameDaySameTypeText } from "@shared/same_day_session";
import { findSameDaySession, lockSameDayTx } from "./visits/same_day";
import { assertNoEmergencyForPhysioVisitTx, isPhysioSessionVisit } from "./visits/emergency_guard";
import {
  checkRequiredPatientData, checkAmputationSite, isAdministrativeOnlyPatch,
} from "@shared/patient_required";
import { checkIntakeSheet, isGovernorate, mergeInjuryDate, normalizeInjuryDate } from "@shared/intake_sheet";
import { aliasCodesByPatient } from "./patient_code/store";
import { registerPatientSearchRoute } from "./patient_search/route";
import {
  listPayableEpisodes, verifyEpisodeBelongs, listDeliveredEpisodes,
  getEpisodeDisplayFieldsByIds,
} from "./device_episodes/store";
import { deriveDevicePaymentDisplay } from "@shared/payment_description";
import { deviceServiceOfPaymentType, hasMixedDeviceEntries } from "@shared/device_attribution";
import { NEW_SERVICE_DEPARTMENT, isPatientClassification } from "@shared/service_taxonomy";
import { DeviceEpisodeError } from "./device_episodes/store";
import * as manufacturingStore from "./manufacturing/store";
import {
  createJournalForPayment,
  createJournalForExpense,
  createJournalForInvoice,
  createJournalForInvoicePayment,
  createJournalForInvoicePriorCredit,
  createJournalForPurchase,
  createJournalForVendorPayment,
  reverseJournalForSource,
} from "./accounting/auto_journal";
import { collectInvoicePayment, createInvoiceWithCash, deleteInvoiceIfUntouched, InvoiceCashError } from "./accounting/invoice_cash";
import { followPatientFileSafely } from "./accounting/invoice_follow";
import { isAiEnabled } from "./ai/provider";
import { suggestExpenseCategory } from "./ai/categorize";
import { explainAnomaly } from "./ai/explain_anomaly";
import { aiChat, type ChatMessage } from "./ai/chat";
import { resolveAiAccess } from "./ai/access";
import { resolvePageContext } from "./ai/page_context";
import { normalizePatientCode } from "@shared/patient_code";
import { getRuleBasedHints, getAiHints } from "./ai/expense_hints";
import { getOrGenerateMonthlyReport } from "./ai/monthly_report";
import { getOrGenerateSmartAudit } from "./ai/smart_audit";
import { generateSurveyReply } from "./ai/survey_reply";
import { registerAiKnowledgeRoutes } from "./ai/knowledge/routes";
import { registerAiConversationRoutes } from "./ai/conversations/routes";
import { recordExchange } from "./ai/conversations/store";
import { lastUserQuestion } from "@shared/ai_conversations";
import { registerTrainingRoutes } from "./training/routes";
import { detectAnomalies, type Anomaly } from "./anomalies/detector";
import { computeActiveReminders, getReminderSnapshot } from "./followups/service";
import { logAudit } from "./accounting/ledger";
import { auditableUser, userAuditDiff } from "./system_user_audit";
import { registerPaymentCorrectionRoutes, enablePaymentCorrectionDecidedNotice } from "./payments/correction_routes";
import { paymentEditMode, paymentDeleteMode, caseCostEditMode } from "@shared/payment_correction_access";
import { paymentCountsOnCase, isUnattributedPayment, unattributedTotals } from "@shared/payment_case";
import { registerDailyReviewRoutes } from "./daily_review/routes";
import {
  requestPaymentCorrection, applyPaymentCorrectionDirect, diffPaymentPatch, parseGiftCount, rehomePaymentDirect,
  assertDeviceAttributionCompatible, CorrectionError, pendingCorrectionsForPatient,
} from "./payments/correction_store";
import { parseOldCaseCostInput } from "@shared/old_case_cost";
import { applyCaseCostEditTx, requestCaseCostChange, pendingCaseCostRequestsForPatient } from "./payments/case_cost_request";

/** نصٌّ غيرُ فارغ أو `null` — والفراغُ لا يُحفَظ كسلسلةٍ فارغة. */
const strOrNull = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

// Validation schemas for admin settings
const branchPasswordSchema = z.object({
  branchId: z.number().positive("معرف الفرع مطلوب"),
  newPassword: z.string().min(4, "كلمة المرور يجب أن تكون 4 أحرف على الأقل"),
});

const backupEmailSchema = z.object({
  email: z.string().email("البريد الإلكتروني غير صالح"),
});

const verifyBranchSchema = z.object({
  branchKey: z.string().min(1, "الفرع مطلوب"),
  username: z.string().min(1, "اسم المستخدم مطلوب"),
  password: z.string().min(1, "كلمة المرور مطلوبة"),
  shift: z.string().optional(),
});

// Username to branch mapping
const usernameToBranch: Record<string, { branchId: number | "admin"; branchName: string }> = {
  "admin": { branchId: "admin", branchName: "مسؤول النظام" },
  "baghdad": { branchId: 1, branchName: "بغداد أطراف" },
  "karbala": { branchId: 2, branchName: "الوارث كربلاء" },
  "dhiqar": { branchId: 3, branchName: "بايونك ذي قار" },
  "mosul": { branchId: 4, branchName: "بايونك الموصل" },
  "kirkuk": { branchId: 5, branchName: "بايونك كركوك" },
};

//  **فرعٌ أُضيف بعد الخمسة** (مركزُ بغداد للعلاج الطبيعي — §4.gq): مفتاحُه في شاشة الدخول `branch-<id>` من
//  `/api/public/closed-branches` (`extra`) لا من القائمة الثابتة، فلا يحتاج فرعٌ جديدٌ تعديلَ الشيفرة.
//  ويُحسم الفرعُ هنا رقماً وحدَه؛ وأنه من فروع الحساب ومفتوحٌ يُفحَص بعده كأيّ فرع.
export function loginBranchIdOf(key: string): number | null {
  const m = usernameToBranch[key];
  if (m) return typeof m.branchId === "number" ? m.branchId : null;
  const dyn = /^branch-(\d+)$/.exec(key);
  return dyn ? Number(dyn[1]) : null;
}

//  **الملفُّ في الذاكرة ثمّ في قاعدة البيانات** (§4.cf) — كان يُكتب على قرص خادم Render فيضيع مع كلّ نشر.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1 },
});


/** نوعُ خدمةِ الجهاز من وسم الزيارة، إن كان وسمَ جهازٍ أصلاً. */
function deviceServiceOfCaseType(treatmentType: unknown): "prosthetic" | "medical_support" | null {
  const v = deviceServiceOfPaymentType(typeof treatmentType === "string" ? treatmentType : null);
  return v === "prosthetic" || v === "medical_support" ? v : null;
}

/** وإلّا فمن خيط الزيارة نفسه — فأكثر الزيارات بلا وسم. */
async function deviceServiceOfCaseId(
  caseId: unknown, patientId: number,
): Promise<"prosthetic" | "medical_support" | null> {
  const id = Number(caseId);
  if (!Number.isFinite(id) || id <= 0) return null;
  const [row] = await db.select({ caseType: patientCases.caseType }).from(patientCases)
    .where(and(eq(patientCases.id, id), eq(patientCases.patientId, patientId)));
  const t = row?.caseType;
  return t === "prosthetic" || t === "medical_support" ? t : null;
}

/**
 * **هل يملك المريضُ هذه الحالةَ فعلاً؟**
 *
 * نافذةُ الدفع صارت تحسم الحالةَ تلقائياً ولا تسأل إلّا عند غموضٍ حقيقيّ،
 * وقائمتُها **حالاتُ المريض وحدها**. لكنّ الواجهةَ ليست حارساً: نافذةٌ
 * قديمة مفتوحةٌ منذ ما قبل التغيير — أو طلبٌ مصنوعٌ بيدٍ — قد يحمل وسمَ
 * «أطراف صناعية» لمريضِ علاجٍ طبيعي، فيدخل مالُه في تقسيم قسمٍ لا يخصّه
 * ويظهر مديناً لجهازٍ لم يطلبه قطّ.
 *
 * والملكيّةُ **ثلاثةُ أدلّة يكفي أحدُها**: علمُ الملفّ، أو خيطُ حالةٍ
 * مفتوح، أو حلقةُ جهاز. ثلاثةٌ لأن الملفّات القديمة تحمل بعضَها دون بعض،
 * والحارسُ يجب أن يردّ الخطأ لا التاريخ.
 */
async function patientOwnsCase(
  patientId: number, caseType: "prosthetic" | "medical_support",
): Promise<boolean> {
  const r = await db.execute<{ owns: boolean }>(sql`
    SELECT (
      EXISTS (
        SELECT 1 FROM patients p
         WHERE p.id = ${patientId}
           AND ${caseType === "prosthetic"
             ? sql`p.is_amputee IS TRUE`
             : sql`p.is_medical_support IS TRUE`}
      )
      OR EXISTS (
        SELECT 1 FROM patient_cases pc
         WHERE pc.patient_id = ${patientId} AND pc.case_type = ${caseType}
      )
      OR EXISTS (
        SELECT 1 FROM patient_device_episodes de
          JOIN patient_cases pc ON pc.id = de.case_id
         WHERE de.patient_id = ${patientId} AND pc.case_type = ${caseType}
      )
    ) AS owns
  `);
  return Boolean((r.rows ?? [])[0]?.owns);
}

/**
 * الصلاحياتُ المخزَّنة سلطةٌ حيّة — لا تُشتقّ من الدور عند كل قراءة (إصلاحٌ
 * 2026-09-01).
 *
 * ══ ما كان يقع ══════════════════════════════════════════════════════════
 * كان دورُ «مدير الفرع» يمنح كلَّ هذه الأعلام تلقائياً (`grantAll`) بصرف
 * النظر عمّا هو مخزَّنٌ فعلاً على صفّه — فسحبُ صلاحيةٍ من مدير فرعٍ بعينه من
 * شاشة المستخدمين كان بلا أثر: يستمرّ يملكها من الدور وحده. نفسُ الشيء
 * لـ«الاستقبال» مع `canManageSurveys`.
 *
 * فصار كلُّ عَلَمٍ من هذه المجموعة **الحقيقةَ المخزَّنة نفسَها** — لا الدورَ.
 * والدالّةُ تُستدعى من نقطتين: عند تسجيل الدخول، وعند كل طلب API لاحق
 * (أدناه، `refreshStoredPermissions`) — نقطةُ خنقٍ واحدة تكفي كلَّ نقطةٍ
 * تقرأ `branchSession.permissions` بعدها، حاضرةً أو مقبلة، فلا تنحرف
 * نسختان يوماً.
 *
 * ══ إكمالٌ ٢٠٢٦-٠٩-١٨ — البابان الحقيقيّان لحقا بالمجموعة ══════════════
 * `canManageTreatmentPlans` و`canManageSurveys` كانا خارج تصحيح ٢٠٢٦-٠٩-٠١
 * (لم يكونا في القائمة التي سمّاها المالكُ يومَها)، **وهما عَلَمان يحرسان
 * نقاطاً فعلية**: الخططُ العلاجية في ثلاث نقاط، والاستبياناتُ في نقطتين.
 * فكان الدورُ يعيد منحَهما — «مدير الفرع» لكليهما و«الاستقبال» للثاني —
 * بعد أن يطفئهما المسؤولُ من شاشة المستخدمين، فيبدو المفتاحُ كأنّه لا
 * يعمل. صارا الآن **الحقيقةَ المخزَّنة وحدَها** كبقيّة المجموعة.
 *
 * ══ ما بقي خارج هذا التصحيح عمداً ══════════════════════════════════════
 * `canManageSettings` · `canManageUsers` — **لا نقطةَ واحدة في الخادم
 * تقرؤهما للتفويض**: نقاطُ `/api/admin/settings` و`/api/admin/users` (و
 * بقيّةُ عائلتهما) تفحص `branchSession.isAdmin` مباشرةً، فمفتاحُهما لا
 * يفتح شيئاً لغير المسؤول العام أصلاً. فلا تُوسَّع صلاحيةُ الخادم هنا ولا
 * تُمَسّ تلك المسارات؛ **والمفتاحان المضلِّلان أُزيلا من نموذج صلاحيات
 * الموظّف** في `AdminSettings.tsx` وحده (٢٠٢٦-٠٩-١٨) — فلا يُطفئ المسؤولُ
 * مفتاحاً يظنّه سلطةً وهو لا يعني شيئاً.
 *
 * وقدراتُ الطبيب/الخبير/اعتماد الخصم
 * (`canWriteMedicalExam`/`canWorkAsExpert`/`canApproveDiscount`) منطقُها
 * القائم منذ ترحيلاتٍ سابقة (٠٢٨ وما بعدها) — قدرةٌ مهنية يحملها صاحبُ
 * الدور ضمناً كما يحمل المسؤولُ سلطته، لا منحاً إدارياً عاماً؛ لم يُطلَب
 * تغييرُها وتغييرُها هنا مخاطرةٌ لا داعي لها.
 *
 * الدورُ ما زال يقرّر **الافتراضات عند إنشاء المستخدم فقط** (قالب
 * `AdminSettings.tsx`) — لا عند كل قراءةٍ لاحقة، تماماً كما طلب المالك.
 */
function buildStoredPermissions(systemUser: SystemUser) {
  //  الأدوارُ كلُّها لا الأعلى وحده (ترحيل ١٠٥، §4.ch): مديرُ فرعٍ إضافيّ يملك ما يملكه المدير.
  const grantAll = hasRole(systemUser, "branch_manager");
  const isAdminRow = systemUser.role === "admin";
  return {
    // ══ محاذاةٌ بالمخزَّن وحده — لا منحَ من الدور بعد اليوم ══════════════
    canViewPatients: Boolean(systemUser.canViewPatients),
    canAddPatients: Boolean(systemUser.canAddPatients),
    canEditPatients: Boolean(systemUser.canEditPatients),
    canDeletePatients: Boolean(systemUser.canDeletePatients),
    canViewPayments: Boolean(systemUser.canViewPayments),
    canAddPayments: Boolean(systemUser.canAddPayments),
    //  «تعديل المدفوعات» و«حذف المدفوعات» تقاعدا (ترحيل ٢٠٨، §4.hh التكملة ٤) — لا يدخلان الجلسةَ فلا يقرؤهما بابٌ منحاً؛
    //  وتصحيحُ الدفعة وحذفُها للمسؤول مباشرةً ولحامل «طلب تصحيح المدفوعات» طلباً (`shared/payment_correction_access.ts`).
    canViewReports: Boolean(systemUser.canViewReports),
    canManageAccounting: Boolean(systemUser.canManageAccounting),
    // الحسابُ الكامل يملكها ضمناً؛ وإلّا فالعَلَمُ الصريح وحده — لا الدور.
    canAddExpenses: Boolean(systemUser.canManageAccounting) || Boolean(systemUser.canAddExpenses),
    canEditVisits: Boolean(systemUser.canEditVisits),
    // كانت مطلقةً من قبل هذا الإصلاح (PR #73) — بلا تغيير هنا.
    canDeleteVisits: Boolean(systemUser.canDeleteVisits),
    canEnterSessions: isAdminRow || Boolean(systemUser.canEnterSessions),
    canManageSessionTargets: isAdminRow || Boolean(systemUser.canManageSessionTargets),
    canViewSessionsReport: isAdminRow || Boolean(systemUser.canViewSessionsReport),
    // ══ محاذاةٌ بالمخزَّن — إكمالُ الإصلاح على البابين الحقيقيَّين
    // (٢٠٢٦-٠٩-١٨) ═══════════════════════════════════════════════════════
    //  هذان العَلَمان **يحرسان نقاطاً فعلية** في الخادم (الخططُ العلاجية
    //  ثلاثُ نقاط، والاستبياناتُ نقطتان)، وكان الدورُ يعيد منحَهما بعد أن
    //  يطفئهما المسؤولُ من الشاشة — فيبدو المفتاحُ كأنّه لا يعمل. فصارا
    //  **الحقيقةَ المخزَّنة وحدَها**، كبقيّة المجموعة أعلاه.
    canManageTreatmentPlans: Boolean(systemUser.canManageTreatmentPlans),
    canManageSurveys: Boolean(systemUser.canManageSurveys),
    // ══ خارجَ هذا التصحيح — بمنطقها القائم بحرفه ══════════════════════════
    //  `canManageSettings`/`canManageUsers`: **لا نقطةَ واحدة في الخادم
    //  تقرؤهما للتفويض** — نقاطُ الإعدادات والمستخدمين كلُّها تفحص
    //  `branchSession.isAdmin` مباشرةً. فلا تُوسَّع هنا ولا تُمَسّ تلك
    //  المسارات؛ والمفتاحان المضلِّلان أُزيلا من نموذج صلاحيات الموظّف في
    //  `AdminSettings.tsx` وحده (٢٠٢٦-٠٩-١٨).
    canManageSettings: grantAll || Boolean(systemUser.canManageSettings),
    canManageUsers: grantAll || Boolean(systemUser.canManageUsers),
    canWorkAsExpert: hasRole(systemUser, "prosthetics_expert") || Boolean(systemUser.canWorkAsExpert),
    //  ومعاينةُ العلاج الطبيعي للأخصائيّ والمشرف العامّ والمسؤول أيضاً (قرارُ المالك ٢٠٢٦-١٠-٠٩، §4.da) — والاختصاصُ يحسمه
    //  `doctorSpecialties` في كلّ باب (العلاجُ الطبيعيُّ وحده لهؤلاء)؛ وهذا ما يُظهر لهم «معايناتي».
    canWriteMedicalExam: hasRole(systemUser, "doctor") || Boolean(systemUser.canWriteMedicalExam) || writesPhysioExamByRole(systemUser),
    canApproveDiscount: Boolean(systemUser.canApproveDiscount),
    // ══ العلاجُ الطبيعي (ترحيل ١٠٤، §4.cg) — عَلَمان مخزَّنان لا يمنحهما دور ══
    //  «المشرف العام» يحمله سليم وهو مدير فرع، فلا يُشتقّ من الدور؛ والمسؤولُ يملكه بسلطته.
    //  و«الإبر الجافة» لأشخاصٍ بأعيانهم بقرار المالك — ولا للمسؤول ضمناً: ليس قراراً إدارياً.
    canSupervisePhysio: isAdminRow || Boolean(systemUser.canSupervisePhysio),
    canDryNeedle: Boolean(systemUser.canDryNeedle),
    //  «تسجيل وتعديل زيارات أقدم من ٣ أيام» (ترحيل ١٨٧، §4.fr) — مفتاحٌ مخزَّن لموظّفٍ بعينه، لا يمنحه دور؛ والمسؤولُ بسلطته.
    canBackdateVisits: isAdminRow || Boolean(systemUser.canBackdateVisits),
    //  «طلب سحب من القاصات» (§4.fy) — مفتاحٌ مخزَّن لا يمنحه دور؛ والمسؤولُ يسحب مباشرةً فلا يطلب.
    canRequestReserveWithdrawal: !isAdminRow && Boolean(systemUser.canRequestReserveWithdrawal),
    //  «طلب استرجاع مبلغ لمريض» (§4.fz) — مفتاحٌ مخزَّن لا يمنحه دور؛ والمسؤولُ يسترجع مباشرةً.
    canRequestRefund: !isAdminRow && Boolean(systemUser.canRequestRefund),
    //  «طلب تصحيح المدفوعات (بموافقة المسؤول)» (ترحيل ٢٠٦، §4.hh) — مفتاحٌ مخزَّن لا يمنحه دور؛ والمسؤولُ يصحّح مباشرةً فلا يطلب.
    canRequestPaymentCorrection: !isAdminRow && Boolean(systemUser.canRequestPaymentCorrection),
    //  «ملخص مرضى اليوم» (ترحيل ١٩٧، §4.gy) — مفتاحٌ مخزَّن يشعله المالكُ لموظّفٍ بعينه، لا يمنحه دور؛ والمسؤولُ بسلطته.
    canViewTodaySummary: isAdminRow || Boolean(systemUser.canViewTodaySummary),
    //  «الوارد المباشر للعلاج الطبيعي» (ترحيل ٢١٨، §4.hw) — لغير المسؤول وحده (المسؤولُ يرى الوارد كلَّه).
    canViewLivePhysioIncome: !isAdminRow && Boolean((systemUser as any).canViewLivePhysioIncome),
    //  «استخدام Bionic AI بلا اعتماد» (ترحيل ٢٠٤، §4.hf) — مفتاحٌ مخزَّن يشعله المالكُ لموظّفٍ بعينه، لا يمنحه دور؛ والمسؤولُ بسلطته.
    canUseBionicAi: isAdminRow || Boolean(systemUser.canUseBionicAi),
  };
}

/**
 * لقطةٌ **لا ماليّة** من دفعات مريض — لمن لا يملك `canViewPayments` على
 * `GET /api/patients/:id` (إصلاحٌ 2026-09-03).
 *
 * ══ لماذا لا يكفي حذفُ `payments` وحده ══════════════════════════════════
 * حذفُ المصفوفة الخام (إصلاحٌ 2026-09-02) صحيحٌ للمال — لكنه كسر أيضاً
 * عدّادَ جلسات العلاج الطبيعي القديم في `PatientDetails.tsx` (بادجُ الرأس
 * و`resolvePurchasedSessions`): للمرضى القدامى بلا `physioPlan` مخزَّن،
 * الدفعاتُ هي **الذاكرة الوحيدة** لعدد الجلسات المشتراة (راجع قسم «خطة
 * الجلسات المشتراة» في CLAUDE.md). فحذفُ الحقل كاملاً كان يُظهر «صفر
 * جلسات» لمريضٍ اشترى فعلاً — كذبةٌ سريريّة لا ماليّة، بقدر ما كانت
 * الأصفارُ الماليةُ كذبةً قبل هذا الإصلاح.
 *
 * ══ والحلّ: اشتقاقٌ لا استعادة ═══════════════════════════════════════════
 * `{treatmentType, sessionCount}` فقط — **لا** معرّفَ دفعةٍ، **لا** مبلغاً،
 * **لا** تاريخاً، **لا** ملاحظة، **لا** فرعاً. مُجمَّعةٌ بنوع العلاج فتُختصر
 * صفوفٌ كثيرة إلى سطرٍ واحد لكلّ نوع. وهذا الشكلُ بعينه ما تتوقّعه
 * `resolvePurchasedSessions` (`shared/pricing.ts`) في معامل `paymentSessions`
 * — فلا تعديلَ في تلك الدالّة المُختبَرة (`test:physio-sessions`)، ولا في
 * طريقة استهلاكها؛ المصدرُ وحده يتبدّل من الصفوف الخام إلى هذه اللقطة.
 */
function summarizePaymentSessions(
  payments: Pick<Payment, "paymentTreatmentType" | "sessionCount" | "returnedSessions">[],
): { treatmentType: string | null; sessionCount: number }[] {
  //  ══ **ولا رايةَ مجّانيّةٍ تخرج من هنا** (تصحيحُ ٢٠٢٦-٠٩-٢١) ═══════════
  //  حاولت تمريرةٌ سابقة أن تفصل المُهدى عن المدفوع في هذا الملخّص كي تصل
  //  الرايةُ إلى `resolvePurchasedSessions` في العميل — **وذاك تسريب**:
  //  «كم جلسةً أُهديت مقابل كم دُفعت» قرارٌ ماليّ (تبرّعٌ أو خصم)، وهذا
  //  المسارُ بعينه يحجب المالَ عمّن لا يملك `canViewPayments`. والعدّادُ
  //  الصحيح يُحسَب الآن **في الخادم** ويصل مجموعاً بلا تصنيف
  //  (`physioSessionsResolved` أدناه).
  //
  //  فالشكلُ عاد كما كان: حقلان لا غير، مُجمَّعان بنوع العلاج — **لا مبلغَ
  //  ولا تاريخَ ولا معرّفَ دفعةٍ ولا رايةَ مجّانيّة**.
  const byType = new Map<string, { treatmentType: string | null; sessionCount: number }>();
  for (const p of payments) {
    const n = Number(p.sessionCount) || 0;
    if (n <= 0) continue;
    const type = p.paymentTreatmentType ?? "";
    const row = byType.get(type);
    if (row) row.sessionCount += n;
    else byType.set(type, { treatmentType: type || null, sessionCount: n });
  }
  //  **والمُرجَعُ باسترجاعٍ معتمَد يُطرح** (ترحيل ١٩٣، §4.fz) — عددٌ بنوعه، لا مال.
  for (const p of payments) {
    for (const r of (p.returnedSessions ?? []) as { treatmentType: string; sessionCount: number }[]) {
      const row = byType.get(r?.treatmentType ?? "");
      if (row) row.sessionCount = Math.max(0, row.sessionCount - Math.max(0, Math.floor(Number(r?.sessionCount) || 0)));
    }
  }
  return Array.from(byType.values()).filter((r) => r.sessionCount > 0);
}

/**
 * **أيملك المريضُ هذه الأنواعَ المتقاعدة؟** (§4.fx) — في خطّته المحفوظة أو في دفعةٍ له قبل اليوم. فدفعةُ صاحبها تُسجَّل وتُعدَّل،
 * ولا تُفتح لغيره: مراجعةٌ مستقلّة وجدت بابَ الدفعة يقبل «تمارين مع أجهزة» (هديّةً تدخل الخطّة) لمريضٍ لم يشترِها قطّ.
 */
async function patientOwnsPhysioTypes(patientId: number, types: string[]): Promise<boolean> {
  if (types.length === 0) return true;
  const p: any = (await storage.getPatient(patientId)) ?? (await (storage as any).getPatientAnyState?.(patientId));
  const plan: any[] = Array.isArray(p?.physioPlan) ? p.physioPlan : [];
  const pays = await storage.getPaymentsByPatientId(patientId);
  return types.every((t) => plan.some((e) => String(e?.treatmentType ?? "").trim() === t)
    || pays.some((x: any) => retiredPhysioTypesIn(x.paymentTreatmentType).includes(t)));
}

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  //  إعادةُ فتح قسمٍ مغلق تُعلَن للموظّف بترويسةٍ على الردّ الناجح (§4.ar البند ٣).
  app.use("/api", caseReopenNoticeMiddleware);
  //  ومريضٌ دخل «معايناتي» يُعلَن لمَن أدخله بالطريقة نفسِها — نافذةٌ لا تُغلق إلّا بـ«حسناً» (§4.em).
  app.use("/api", examQueuedNoticeMiddleware);
  app.use("/api", lateCapNoticeMiddleware);
  //  ودفعةٌ من ٣٥٠ ألفاً فما فوق تطلق شرائطَ ملوّنة عند مَن سجّلها — بالطريقة نفسِها (§4.ga).
  app.use("/api", bigPaymentNoticeMiddleware);
  app.use("/api", paymentActorMiddleware);
  //  وبطاقةُ الكي كارت المختارة في نافذة الدفع تُفحص قبل أن يبدأ شيء (§4.je).
  app.use("/api", qiCardRequestGuard);
  app.use("/api", sessionSeriesMiddleware);
  //  وبعد كلّ شراءٍ لمريضٍ مؤهَّلٍ بلا جهاز: «نزّل التطبيق للمريض» — بالطريقة نفسِها (بوابةُ المريض، ترحيل ٢٢٤).
  app.use("/api", portalInviteMiddleware);
  //  ══ تشخيصٌ مؤقّت — «وصولُ الطلب الخام» قبل أيّ كود جلسة ═══════════════
  //  محصورٌ بفحص نمطٍ رخيص على طريقين محدَّدين فقط (راجع الملفّ)؛ كلُّ طلبٍ
  //  آخر يمرّ بلا أثر. يُزال مع بقيّة الاستدعاءات المذكورة أعلاه.
  app.use(diagRawArrivalMiddleware);
  await setupAuth(app);
  //  ══ التحديثُ الحيّ لكلّ مستخدم (§4.cy) — إشارةٌ بلا بيانات بعد كلّ كتابةٍ تنجح ══════════════════════════════════════
  //  الوسيطُ قبل النقاط كلِّها فيرى كلَّ كتابة. (واتصالُ الصفحة الدائم بعد قراءة الحساب حيّاً أدناه.)
  app.use(liveBroadcastMiddleware);
  //  «انتهاءُ وسيط الجلسة» — بلا لمسٍ لـ`setupAuth` أو إعداد الجلسة نفسِها.
  app.use(diagSessionCompletedMiddleware);

  // ══ تحديثُ الصلاحيات حيّاً — بلا خروجٍ وعودة (إصلاحٌ 2026-09-01، وحُصِّن
  // 2026-09-02 — راجع القسم أدناه) ═══════════════════════════════════════
  // جلسةُ الدخول تحمل لقطةَ الصلاحيات لحظةَ الدخول فقط. فسحبُ صلاحيةٍ من
  // مستخدمٍ **الآن** من شاشة المستخدمين كان يبقى بلا أثر حتى يخرج ويعود —
  // والمطلوب أن يسري فوراً على كل طلبٍ لاحق لمستخدمٍ لم يخرج من جلسته.
  //
  // فتُعاد قراءةُ صفّ المستخدم من القاعدة **قبل** كل نقطةِ API وتُعاد بناءُ
  // `branchSession.permissions` بها — بالدالّة القانونية نفسِها التي يبنيها
  // بها تسجيلُ الدخول، فلا تنحرف نسختان. ونقطةُ خنقٍ واحدة هنا تكفي كلَّ
  // نقطةٍ تقرأ `branchSession.permissions` بعدها — حاضرةً أو مقبلة — بلا
  // حاجةٍ لتعديل كلّ نقطةٍ على حدة.
  //
  // **مركَّبةٌ قبل `registerAuthRoutes` عمداً**: فتشمل `/api/auth/user`
  // نفسَها — وهي نقطةُ التحديث التي تناديها الواجهةُ
  // (`refreshBranchSessionFromServer` في `client/src/components/
  // BranchGate.tsx`) عند إعادة تحميل الصفحة وعند عودة التركيز إليها، فلا
  // تبقى استثناءً بائتاً يرجع الصلاحياتِ القديمة.
  //
  // **ولا تُمَسّ الجلسةُ الإداريّة**: المسؤولُ العام محميٌّ بعَلَم `isAdmin`
  // نفسِه في كل نقاط الفحص — لا حاجةَ لإعادة قراءة، وحسابُ المسؤول القديم
  // (تسجيلٌ عبر كود المسؤول من `system_settings`) لا يحمل `userId` أصلاً
  // فيمرّ بلا لمس، تماماً كقاعدة «المسؤولُ العام يبقى بكامل صلاحياته».
  //
  // ══ ثلاثُ نتائج لا نتيجتان (تحصينٌ 2026-09-02 — بنفس مبدأ القراءة الحيّة
  // لـ`canWriteMedicalExam` في `medical/store.ts`: `!user || user.isActive
  // === false` ⟶ يُقفَل لا يُترَك على حاله) ══════════════════════════════
  // (١) **الصفُّ مفقود** (حُذف المستخدمُ من القاعدة) ⟶ ٤٠١ + إنهاءُ الجلسة
  //     كاملةً. لا معنى لصلاحياتٍ قديمة لمستخدمٍ لم يعد موجوداً، ولا معنى
  //     لإبقاء نصفِ جلسة تُعيد ٤٠١ صامتاً على كل طلبٍ لاحق.
  // (٢) **`isActive === false`** (عُطِّل الحساب) ⟶ ٤٠١ + إنهاءُ الجلسة،
  //     بالسبب نفسِه تماماً.
  // (٣) **عطلٌ حقيقيٌّ في القاعدة** (شبكةٌ أو Postgres نفسُه) ⟶ ٥٠٣ —
  //     و**بلا** إنهاء جلسة: هذا عطلٌ عابر لا حكمٌ على الحساب، والعميلُ
  //     يعيد المحاولة بلا إعادة دخول. **وهذا الفرقُ الجوهريّ عن السلوك
  //     القديم**: كانت القاعدةُ تُبتلَع وتُفوَّض الطلبُ بمنحةِ الجلسة
  //     القديمة المخبَّأة — وهذا بالضبط «الفشلُ المفتوح» الذي يمنعه هذا
  //     التحصين. تعذّرُ التحقّق الحيّ ليس إذناً.
  app.use(async (req, res, next) => {
    if (!req.path.startsWith("/api")) return next();
    const branchSession = (req.session as any)?.branchSession;
    //  **والمسؤولُ ذو الحساب يُقرأ حيّاً كذلك** (§4.ar البند ٧): كان مستثنىً، فتخفيضُه أو تعطيلُه لا يسري حتى
    //  يخرج. ودخولُ الطوارئ القديم (بلا `userId`) وحده يمرّ بلا لمس.
    if (!branchSession || !branchSession.userId) return next();
    let fresh: SystemUser | undefined;
    let closed: Set<number>;
    try {
      fresh = await storage.getSystemUser(branchSession.userId);
      closed = await closedBranchIds();
    } catch (err) {
      console.error("[permissions] تعذّر التحقّقُ من الصلاحيات حيّاً — عطلٌ في القاعدة، فالطلبُ يُردّ لا يُفوَّض بمنحةٍ قديمة:", err);
      //  `error` كبقيّة ردود «الخادم مشغول» (تشبّعُ المِجمَع — `server/db.ts`)، و`message` لقارئها القديم.
      const busy = "الخادم مشغولٌ الآن — تعذّر التحقّق من الصلاحيات، أعد المحاولة بعد لحظات";
      return res.status(503).json({ message: busy, error: busy });
    }
    //  مسؤولٌ **بلا صفّ** لا يقع من التطبيق — حسابُ المسؤول لا يُحذف ولا يُعطَّل (`ADMIN_ACCOUNT_PROTECTED_MESSAGE`)
    //  — فيمرّ كما كان قبل البند ٧ (وجلساتُ الاختبار تعتمد عليه). وصفٌّ قائم يُطبَّق حيّاً، ومنه التخفيض.
    if (!fresh && branchSession.isAdmin) return next();
    if (!fresh || fresh.isActive === false) {
      return req.session.destroy(() => {
        res.status(401).json({ message: "انتهت صلاحية الجلسة — الحساب لم يعد نشطاً، سجّل الدخول من جديد" });
      });
    }
    //  **والفروعُ والدورُ والمسؤوليّةُ مع الصلاحيات** (§4.ar البند ٧) — بقواعد الدخول نفسِها.
    const { branchChanged, revoked } = applyFreshUser(branchSession, fresh, buildStoredPermissions(fresh), closed);
    if (revoked) {
      return req.session.destroy(() => {
        res.status(401).json({ message: accessibleBranchesOf(fresh!).some((id) => closed.has(id))
          ? "فرعك مغلق مؤقتاً — لا دخول إليه حتى يُعاد فتحه"
          : "لم يعد لحسابك فرعٌ تعمل فيه — راجع المسؤول ثمّ سجّل الدخول من جديد" });
      });
    }
    if (branchChanged) {
      try {
        branchSession.branchName = branchSession.branchId
          ? ((await storage.getBranch(branchSession.branchId))?.name ?? "فرع غير معروف")
          : (branchSession.isAdmin ? "مسؤول النظام" : null);
      } catch { /* الاسمُ للعرض وحده — لا يحجب الطلب */ }
    }
    next();
  });

  registerAuthRoutes(app);
  //  اتصالُ الصفحة الدائم (§4.cy) — **بعد** قراءة الحساب حيّاً أعلاه: حسابٌ عُطِّل أو حُذف لا يفتحه.
  registerLiveStream(app, isAuthenticated);
  //  §4.kk — أوامرُ المشرف العام للعلاج الطبيعي تنتظر اعتمادَ المسؤول: **قبل كلّ النقاط** (بوّابةٌ تحفظ الأمرَ طلباً، واعتمادٌ يعيده إلى نقطته).
  registerSupervisorApprovals(app, isAuthenticated, buildStoredPermissions);

  //  مجلّدُ `/uploads` المفتوح بلا دخول أُزيل (§4.cf): المستنداتُ تُقرأ من `/api/documents/:id/file` بجلسةٍ تصل المريض.

  // Helper to get user branch
  //
  // ══ `isAdmin` — الحقلُ الشبح الذي لم يكن موجوداً (إصلاحٌ 2026-09-03) ═════
  // `ctx.isAdmin` كان يُقرأ في أربعة مواضع (`GET /api/patients` و`GET
  // /api/patients/:id`) بافتراض أنها كائنُ `getUserContext` القياسيّ في
  // `sessions_module/permissions.ts` (وذاك يحمل `isAdmin` فعلاً) — لكنّ
  // هذه دالّةٌ محليّة منفصلة تُظلِّل الاسمَ نفسَه ولم تكن تحمله، فكانت
  // `ctx.isAdmin` تُقيَّم `undefined` دائماً: مسؤولٌ عامٌّ صفُّه الشخصيّ
  // بأعلامٍ مُطفَأة كان يُرفَض على البابين رغم `isAdmin` الحقيقية في جلسته.
  // العلاجُ عند المصدر الواحد هنا — لا تعديل كلّ موضع استهلاكٍ على حدة.
  const getUserContext = (req: any) => {
    const branchSession = (req.session as any)?.branchSession;
    return {
      userId: branchSession?.userId,
      role: branchSession?.role || (branchSession?.isAdmin ? 'admin' : 'staff'),
      roles: rolesOf(branchSession),
      branchId: branchSession?.branchId,
      isAdmin: Boolean(branchSession?.isAdmin),
    };
  };

  // Returns the branch ID that should be used to filter list/aggregate
  // results for the current user. Non-admins are ALWAYS pinned to their
  // own branch — the client cannot escape this by sending a different
  // branchId in the query string. Admins may pass any branchId or omit
  // it (= all branches).
  //
  // Use this everywhere that exposes data by branch: accounting summaries,
  // expenses, invoices, purchases, statistics, debtors, daily summaries.
  const enforceBranchAccess = (req: any): number | undefined => {
    const branchSession = (req.session as any)?.branchSession;
    const isAdmin = branchSession?.isAdmin;
    if (!isAdmin) {
      return branchSession?.branchId ?? undefined;
    }
    const requested = req.query?.branchId;
    if (requested === undefined || requested === null || requested === '' || requested === 'all') {
      return undefined;
    }
    const id = parseInt(String(requested));
    return Number.isNaN(id) ? undefined : id;
  };

  //  **مالُ التقارير بمفتاح «عرض المدفوعات» لا بالدور** (قرارُ المالك ٢٠٢٦-٠٩-٣٠، تدقيقُ
  //  لوحة الصلاحيات). لوحةُ التحكّم تُخفي البطاقاتِ المالية به منذ زمن، والخادمُ كان يرسل
  //  الأرقامَ لكلّ مسجَّل — فالإخفاءُ كان تجميلاً. الآن يرسل الأعدادَ ويُصفِّر المال.
  const mayViewMoney = (req: any): boolean => {
    const bs = req.session?.branchSession;
    return Boolean(bs?.isAdmin) || bs?.permissions?.canViewPayments === true;
  };

  // Returns true when the requester is the system admin OR a
  // branch_manager. Left only where no permission switch exists (the retired
  // transfer door, deleting a document). Anything a switch covers is gated
  // by that switch instead (owner, 2026-09-30: the switch governs, not the role).
  // Branch isolation is checked separately at each call site.
  const isAdminOrManager = (req: any): boolean => {
    const branchSession = (req.session as any).branchSession;
    return Boolean(branchSession?.isAdmin) || hasRole(branchSession, "branch_manager");
  };

  // Branches the requester can act on. Admin returns null (=
  // "everywhere"); non-admin returns the union of accessibleBranches
  // (multi-branch) and branchId (legacy single). Used by the
  // branch-isolation checks on the admin-style endpoints below.
  const accessibleBranchesFor = (req: any): number[] | null => {
    const branchSession = (req.session as any).branchSession;
    if (branchSession?.isAdmin) return null;
    const list = Array.isArray(branchSession?.accessibleBranches) ? branchSession.accessibleBranches : [];
    if (list.length > 0) return list;
    return branchSession?.branchId ? [branchSession.branchId] : [];
  };

  // ══ **مَن يصل هذا الملفّ، وإلى أيّ فرعٍ تُنسَب حركتُه** (ترحيل ٠٨٠) ═══
  //  فرعُ التسجيل **أو** فرعٌ أُتيح له الملفّ. ولا يُكتب
  //  `allowed.includes(patient.branchId)` في أيّ حارسٍ بعد اليوم: تلك تقرأ
  //  فرعَ التسجيل وحده فتحجب فرعاً مُنح رؤيةَ الملفّ صراحةً.
  const reachesPatient = async (
    req: any, patient: { id: number; branchId: number | null } | null | undefined,
  ): Promise<boolean> => {
    if (!patient) return false;
    return await scopeReachesPatient(accessibleBranchesFor(req), patient as any);
  };

  //  ══ **ردُّ الرقم المسجَّل لغيره — بأسماء حامليه** (§4.ef) ══ فتسأل الشاشةُ «الشخص نفسه أم قريبٌ له؟» بدل رسالةٍ تُغلق الباب.
  //  و`reachable`: يفتح السائلُ ملفَّه؟ — «الشخص نفسه» ينقله إليه، وإلّا يُقال أين الملفّ.
  const phoneConflictBody = async (req: any, err: PatientPhoneConflictError) => ({
    message: err.message,
    code: "patient_phone_conflict",
    holders: await Promise.all((err.holders ?? []).map(async (h: ActivePhoneHolderRow) => ({
      id: h.id, name: h.name, patientCode: h.patientCode, branchName: h.branchName,
      reachable: await reachesPatient(req, { id: h.id, branchId: h.branchId }),
    }))),
  });

  //  **الفرعُ الذي تُنسَب إليه حركةٌ جديدة** — «الفرع الذي حدثت فيه».
  //  موظّفُ ذي قار يقبض على ملفٍّ مسجَّلٍ في كربلاء ⟶ الدفعةُ في ذي قار،
  //  وحسابُ كربلاء لا يتغيّر بحرف.
  //  **المسؤولُ العامّ يختار الفرعَ لمريضٍ بفرعين** (§4.ay) — يُسأل قبل أيّ كتابة.
  const adminBranchChoiceNeeded = async (
    req: any, patient: { id: number; branchId: number | null },
  ): Promise<boolean> => {
    const bs = (req.session as any).branchSession;
    return adminMustChooseBranch({
      isAdmin: Boolean(bs?.isAdmin), sessionBranchId: bs?.branchId ?? null,
      patientBranchIds: await patientBranchIdsOf(patient as any),
    });
  };

  const actingBranchFor = async (
    req: any, patient: { id: number; branchId: number | null },
  ): Promise<number | null> => {
    const bs = (req.session as any).branchSession;
    return resolveActingBranchId({
      scope: accessibleBranchesFor(req),
      sessionBranchId: bs?.branchId ?? null,
      homeBranchId: patient.branchId,
      patientBranchIds: await patientBranchIdsOf(patient as any),
    });
  };

  // Who may collect cash against an invoice — the ONE predicate for both
  // /api/invoices/:id/collect and its deprecated alias /api/invoices/:id/payment
  // (invoice cash truth, 2026-08-26). Kept in one place so the two doors
  // can never drift on who is allowed through them.
  const canCollectInvoice = (branchSession: any): boolean =>
    Boolean(
      branchSession?.isAdmin
      || branchSession?.permissions?.canManageAccounting
      || branchSession?.permissions?.canAddPayments,
    );

  // Helper to check permissions from session
  const getPermissions = (req: any) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    
    // Default admin permissions
    const adminPermissions = {
      canViewPatients: true,
      canAddPatients: true,
      canEditPatients: true,
      canDeletePatients: true,
      canViewPayments: true,
      canAddPayments: true,
      canViewReports: true,
      canManageAccounting: true,
      canManageSettings: true,
      canManageUsers: true,
      canManageTreatmentPlans: true,
      canManageSurveys: true,
      canEnterSessions: true,
      canManageSessionTargets: true,
      canViewSessionsReport: true,
    };

    // Default branch staff permissions — matches schema defaults in system_users:
    // add-only access, edit/delete reserved for admin per policy. Stored
    // per-user permissions from the database override this fallback.
    const branchPermissions = {
      canViewPatients: true,
      canAddPatients: true,
      canEditPatients: false,
      canDeletePatients: false,
      canViewPayments: true,
      canAddPayments: true,
      canViewReports: true,
      canManageAccounting: false,
      canManageSettings: false,
      canManageUsers: false,
      canManageTreatmentPlans: false,
      canManageSurveys: true,
      canEnterSessions: false,
      canManageSessionTargets: false,
      canViewSessionsReport: false,
    };
    
    // Return stored permissions if available, else default based on admin status
    if (branchSession?.permissions) {
      return branchSession.permissions;
    }
    
    return isAdmin ? adminPermissions : branchPermissions;
  };

  // Admin code verification (legacy - uses same logic as branch login with admin branchId)
  //  **كلمةُ المسؤول المشتركة أُغلقت** (قرارُ المالك ٢٠٢٦-١٠-٠٢، §4.bk): الصفحاتُ التي كانت تطلبها (`AdminGate`) تُفتح الآن
  //  لجلسة مسؤولٍ عامّ بحسابه الشخصيّ وحدها — بلا كود. وما يُرسَل من كودٍ يُتجاهَل.
  app.post("/api/verify-admin", isAuthenticated, async (req, res) => {
    if ((req.session as any)?.branchSession?.isAdmin === true) return res.json({ success: true });
    return res.status(403).json({ message: "هذه الصفحة للمسؤول العام — ادخل بحسابك الشخصي" });
  });

  // Branch password verification - supports both system_users and legacy auth
  app.post("/api/verify-branch", async (req, res) => {
    //  محاولةٌ محجوزة لم يُحكم عليها بعد (خطأُ خادمٍ بعد الحجز يردّها — لا يُحسب على الموظّف كلمةَ سرٍّ خاطئة).
    let pendingRefund: (() => Promise<void>) | null = null;
    try {
      const parsed = verifyBranchSchema.parse(req.body);
      const { branchKey, username, password, shift } = parsed;
      const trimmedInput = password.trim();
      const normalizedBranchKey = branchKey.toLowerCase().trim();
      const normalizedUsername = username.toLowerCase().trim();
    
      console.log("Branch verification attempt:", { branchKey: normalizedBranchKey, username: normalizedUsername, passwordLength: password?.length });

      //  **حدُّ المحاولات** (قرارُ المالك ٢٠٢٦-١٢-٠٣ — §4.ie): تُحجز المحاولةُ قبل فحص كلمة السر، والموقوفُ يُردّ بلا فحص.
      const loginKeys = staffLoginKeys(normalizedUsername, req.ip);
      //  عطلُ الجدول لا يُغلق الدخولَ على الجميع (ترحيلٌ لم يُطبَّق مثلاً): يُسجَّل ويمضي الدخولُ بلا حدّ.
      const slot = await reserveStaffLoginSlot(loginKeys).catch((e) => {
        console.error("[auth] login attempts unavailable:", e?.message ?? e);
        return { left: STAFF_LOGIN_MAX_FAILURES, lockedUntil: null as Date | null, ipLocked: false, unavailable: true as const };
      });
      if ("waitSec" in slot) {
        return res.status(429).json({ error: "staff_login_locked",
          message: slot.scope === "account" ? STAFF_ACCOUNT_SLOW_MESSAGE : staffLoginLockedText(slot.waitSec), retryAfterSec: slot.waitSec });
      }
      const refund = async () => { if (!("unavailable" in slot)) await refundStaffLoginSlot(loginKeys, { ipCounted: !slot.ipLocked }).catch(() => {}); };
      pendingRefund = refund;
      //  كلُّ رفضٍ لكلمة سرٍّ خاطئة أو اسمٍ غير موجود يمرّ من هنا: رسالةٌ واحدة وكم بقي — أو الإيقافُ إن بلغته هذه المحاولة (بسطر تدقيق).
      const loginFailed = async (message?: string) => {
        pendingRefund = null;
        if (slot.lockedUntil) {
          const retryAfterSec = Math.ceil((slot.lockedUntil.getTime() - Date.now()) / 1000);
          logAudit({ entityType: "session", entityId: 0, action: "login_locked", userId: null, userName: normalizedUsername,
            newValues: { username: normalizedUsername, minutes: STAFF_LOCK_MINUTES }, ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
            notes: `إيقافُ الدخول ${STAFF_LOCK_MINUTES} دقيقة بعد ${STAFF_LOGIN_MAX_FAILURES} محاولات خاطئة` }).catch(() => {});
          return res.status(429).json({ error: "staff_login_locked", message: staffLoginLockedText(retryAfterSec), retryAfterSec });
        }
        //  الشبكةُ كثرت أخطاؤها: الخاطئةُ تُردّ منها (والصحيحةُ تمرّ أعلاه).
        if (slot.ipLocked) return res.status(429).json({ error: "staff_login_network_locked", message: STAFF_IP_LOCKED_MESSAGE, retryAfterSec: STAFF_LOCK_MINUTES * 60 });
        return res.status(401).json({ error: "staff_login_failed", message: message ?? staffLoginFailedText(slot.left), attemptsLeft: slot.left });
      };
    
      // ===== NEW: Try system_users table first =====
      const systemUser = await storage.getSystemUserByUsername(normalizedUsername);
      //  **الزمنُ لا يفضح الاسم** (المراجعةُ المستقلّة): اسمٌ غير موجود يُفحص بتجزئةٍ وهمية بالكلفة نفسِها.
      if (!(systemUser && systemUser.isActive && systemUser.passwordHash)) await bcrypt.compare(trimmedInput, DUMMY_PASSWORD_HASH);
      
      if (systemUser && systemUser.isActive && systemUser.passwordHash) {
        // User found in system_users table - verify password
        const isValidPassword = await bcrypt.compare(trimmedInput, systemUser.passwordHash);
        
        if (isValidPassword) {
          //  كلمةُ السرّ صحيحة ⟵ المحاولةُ تُردّ (ولو رُفض الدخولُ بعدها لفرعٍ مغلق أو فرعٍ ليس له).
          pendingRefund = null;
          await refund();
          const isAdmin = systemUser.role === "admin";

          // Multi-branch resolution. accessibleBranches is the full
          // list this user can act on. For legacy single-branch users
          // it's just [branchId]. The active branchId starts as the
          // first entry; the user can switch via /api/auth/switch-branch.
          //  القاعدةُ نفسُها التي تُعيد بها المِعترِضةُ الحيّة بناءَ الجلسة (البند ٧) — لا نسختان.
          //  **والفرعُ المغلقُ مؤقتاً لا يُدخَل** (ترحيل ٠٩٤، §4.bw) — يسقط من فروع غير المسؤول كأنه سُحب.
          const closed = await closedBranchIds();
          const allAssigned: number[] = accessibleBranchesOf(systemUser);
          const accessibleBranches: number[] = isAdmin ? allAssigned : allAssigned.filter((id) => !closed.has(id));
          if (!isAdmin && allAssigned.length > 0 && accessibleBranches.length === 0) {
            return res.status(401).json({ message: "فرعك مغلق مؤقتاً — لا دخول إليه حتى يُعاد فتحه" });
          }
          let userBranchId = isAdmin ? 0 : (accessibleBranches[0] ?? 0);

          // For non-admin users, verify the selected branch matches one
          // of their assigned branches. Multi-branch users can pick any
          // of their branches at login time and we'll respect it.
          //  ══ **والفرعُ المختار هو فرعُ الجلسة** (واقعةُ زين العابدين وليد، ٢٠٢٦-١٠-٠١) ══
          //  كان يُفحَص ثمّ يُهمَل: الجلسةُ تأخذ **أوّلَ** فرعٍ في حساب الموظّف أيّاً كان ما اختاره. فموظّفُ ذي قار
          //  الذي يبدأ حسابُه بكربلاء يدخل «ذي قار» ويعمل في جلسة كربلاء — وكلُّ دفعةٍ يقبضها تُنسَب لكربلاء
          //  (`actingBranchFor` تقرأ فرعَ الجلسة). والفرعُ المختار يُعتمَد الآن بعد ثبوت أنه من فروعه.
          if (!isAdmin && accessibleBranches.length > 0) {
            const chosenBranchId = loginBranchIdOf(normalizedBranchKey);
            if (chosenBranchId !== null) {
              if (closed.has(chosenBranchId)) {
                return res.status(401).json({ message: `${BRANCH_CLOSED_MESSAGE} — لا دخول إليه حتى يُعاد فتحه` });
              }
              if (!accessibleBranches.includes(chosenBranchId)) {
                return res.status(401).json({ message: "لا يمكنك الدخول إلى هذا الفرع" });
              }
              userBranchId = chosenBranchId;
            }
          }

          // Get branch name for the active branch.
          let branchName = "مسؤول النظام";
          if (!isAdmin && userBranchId) {
            const branch = await storage.getBranch(userBranchId);
            branchName = branch?.name || "فرع غير معروف";
          }

          const userShift = (hasRole(systemUser, "reception") || hasPhysioRole(systemUser)) ? (shift || "auto") : "auto";

          // ══ الصلاحياتُ المخزَّنة سلطةٌ حيّة — لا مِنحةَ دورٍ عامّة بعد
          // اليوم (إصلاحٌ 2026-09-01) ══════════════════════════════════════
          // كانت هذه الكتلة تبني الكائن هنا حرفياً بمنطق «مدير الفرع =
          // كلُّ شيء صحيح» (`grantAll`). صارت تستدعي `buildStoredPermissions`
          // — الدالّةُ القانونية الوحيدة، تُستدعى هنا **وعند كل طلب API
          // لاحق** (انظر المِعترِضة أعلى `registerRoutes`) فلا تنحرف
          // نسختان. التفصيلُ الكامل في تعليق الدالّة نفسِها.
          const permissions = buildStoredPermissions(systemUser);

          // Store session with user permissions
          (req.session as any).branchSession = {
            branchId: userBranchId,
            // Full set of branches this user can switch between. Used
            // by the branch-switcher in the header.
            accessibleBranches: isAdmin ? accessibleBranches : (userBranchId ? [userBranchId] : []),
            assignedBranches: accessibleBranches,
            isAdmin: isAdmin,
            userId: systemUser.id,
            role: systemUser.role,
            roles: rolesOf(systemUser),
            displayName: systemUser.displayName,
            shift: userShift,
            language: systemUser.language || "ar",
            permissions,
            branchName,
          };

          console.log("System user authenticated:", { username: normalizedUsername, role: systemUser.role, branchId: userBranchId });

          // Login event into the existing audit_log so it shows up
          // alongside create/update/delete on the employee accuracy
          // panel. Fire-and-forget — never block the auth response.
          logAudit({
            entityType: "session",
            entityId: systemUser.id,
            action: "login",
            userId: systemUser.id,
            userName: systemUser.displayName,
            branchId: systemUser.branchId ?? null,
            ipAddress: req.ip ?? null,
            userAgent: req.get("user-agent") ?? null,
          }).catch(() => { /* logged inside */ });

          return res.json({
            branchId: userBranchId,
            branchName: branchName,
            accessibleBranches: isAdmin ? accessibleBranches : (userBranchId ? [userBranchId] : []),
            assignedBranches: accessibleBranches,
            isAdmin: isAdmin,
            userId: systemUser.id,
            displayName: systemUser.displayName,
            role: systemUser.role,
            roles: rolesOf(systemUser),
            shift: userShift,
            language: systemUser.language || "ar",
            permissions,
          });
        }
        // Password doesn't match for system user - don't fall through to legacy
        return loginFailed();
      }
      
      // ===== LEGACY: Fall back to branch-based authentication =====
      // Check if branch key exists in mapping
      const branchMapping = usernameToBranch[normalizedBranchKey];
      if (!branchMapping) {
        return loginFailed();
      }
      
      const { branchId, branchName } = branchMapping;
      
      // Verify username matches the branch key (legacy behavior)
      if (normalizedUsername !== normalizedBranchKey) {
        return loginFailed();
      }
      
      //  **دخولُ الطوارئ القديم أُغلق** (قرارُ المالك ٢٠٢٦-١٠-٠٢، §4.bk): «مسؤول» بكلمة مرورٍ مشتركة بلا حساب — كلُّ ما يفعله
      //  يُسجَّل بلا اسم. فالمسؤولُ يدخل بحسابه الشخصيّ وحده (فرعُ `system_users` أعلاه).
      if (branchId === "admin") {
        return loginFailed("دخولُ «مسؤول» بكلمة المرور المشتركة أُغلق — ادخل باسم المستخدم وكلمة المرور الخاصّة بك");
      }

      // ===== LEGACY BRANCH-SHARED LOGIN — DISABLED =====
      // Previously every branch had a single shared password that any
      // staff member could use. That meant a person who knew the
      // shared key could log in without ever appearing in the
      // system_users table — invisible to the admin and impossible
      // to revoke individually. We've migrated every employee to a
      // proper system_users account, so this fallback is gone.
      //
      // The "admin" branch key above stays as the last-resort
      // recovery path for the system owner. Everything else now
      // requires a real account.
      console.warn(
        "[auth] Rejected legacy branch-shared login attempt:",
        { branchKey: normalizedBranchKey, username: normalizedUsername }
      );
      return loginFailed();
    } catch (err) {
      if (pendingRefund) await (pendingRefund as () => Promise<void>)();
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0].message });
      }
      throw err;
    }
  });

  // Switches the active branch for a multi-branch user. The new
  // branchId must be in the user's accessibleBranches list — admins
  // are not constrained because their branchId is 0 (cross-branch).
  // Updates session.branchId; subsequent requests will use the new
  // branch for all isolation checks.
  app.post("/api/auth/switch-branch", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const { branchId } = req.body ?? {};
    const targetBranchId = Number(branchId);
    //  **والمسؤولُ العامّ يعود إلى «كل الفروع»** (§4.ay) — فرعُه `0` كما يدخل.
    if (branchSession?.isAdmin && targetBranchId === 0) {
      (req.session as any).branchSession.branchId = 0;
      (req.session as any).branchSession.branchName = "مسؤول النظام";
      return res.json({ branchId: 0, branchName: "كل الفروع" });
    }
    if (!Number.isFinite(targetBranchId) || targetBranchId <= 0) {
      return res.status(400).json({ message: "معرّف الفرع غير صالح" });
    }
    //  **التبديلُ بين فروع الحساب كلِّها** (§4.ay) — لا النطاقِ المُضيَّق على الفرع النشط.
    const accessible: number[] = Array.isArray(branchSession?.assignedBranches)
      ? branchSession.assignedBranches
      : Array.isArray(branchSession?.accessibleBranches) ? branchSession.accessibleBranches : [];
    if (!branchSession?.isAdmin && !accessible.includes(targetBranchId)) {
      return res.status(403).json({ message: "هذا الفرع ليس ضمن صلاحيّاتك" });
    }
    if (!branchSession?.isAdmin && (await closedBranchIds()).has(targetBranchId)) {
      return res.status(403).json({ message: BRANCH_CLOSED_MESSAGE });
    }
    const branch = await storage.getBranch(targetBranchId);
    if (!branch) return res.status(404).json({ message: "الفرع غير موجود" });

    (req.session as any).branchSession.branchId = targetBranchId;
    (req.session as any).branchSession.branchName = branch.name;
    if (!branchSession?.isAdmin) {
      (req.session as any).branchSession.assignedBranches = accessible;
      (req.session as any).branchSession.accessibleBranches = [targetBranchId];
    }
    res.json({ branchId: targetBranchId, branchName: branch.name });
  });


  // Admin Settings API - Only for admins
  app.get("/api/admin/settings", isAuthenticated, async (req, res) => {
    const branchSession = (req.session as any).branchSession;
    if (!branchSession?.isAdmin) {
      return res.status(403).json({ message: "غير مصرح" });
    }
    
    const settings = await storage.getAllSystemSettings();
    const branches = await storage.getBranches();
    const branchPasswords = await storage.getAllBranchPasswords();
    
    const branchPasswordsWithNames = branches.map(branch => {
      const pw = branchPasswords.find(bp => bp.branchId === branch.id);
      const envKey = `BRANCH_PASSWORD_${branch.id}`;
      const envPassword = process.env[envKey]?.trim() || null;
      return {
        branchId: branch.id,
        branchName: branch.name,
        hasPassword: !!pw || !!envPassword,
        currentPassword: envPassword,
      };
    });
    
    res.json({
      settings: settings.map(s => ({ key: s.settingKey, hasValue: !!s.settingValue })),
      branches: branchPasswordsWithNames
    });
  });
  
  // Update admin password
  // Self-service password change for any staff account (owner, 2026-07-30).
  // The employee proves the CURRENT password first, so a device left unlocked
  // can't be used to lock its owner out. The new password is stored hashed AND
  // in the admin-only plaintext column, so the owner keeps seeing it on the
  // users screen exactly as before — that was the owner's condition.
  //
  // The legacy "admin" key has no system_users row (no userId on the session),
  // so it can't use this route; it keeps its own endpoint below.
  app.post("/api/auth/change-password", isAuthenticated, async (req, res) => {
    const branchSession = (req.session as any).branchSession;
    const userId = branchSession?.userId;
    if (!userId) {
      return res.status(400).json({ message: "هذا الحساب لا يملك كلمة سر شخصية — غيّرها من إعدادات المسؤول" });
    }

    const currentPassword = String(req.body?.currentPassword ?? "").trim();
    const newPassword = String(req.body?.newPassword ?? "").trim();
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ message: "أدخل كلمة السر الحالية والجديدة" });
    }
    if (newPassword.length < 4) {
      return res.status(400).json({ message: "كلمة السر الجديدة قصيرة جداً (4 أحرف على الأقل)" });
    }

    const user = await storage.getSystemUser(userId);
    if (!user || user.isActive === false) {
      return res.status(404).json({ message: "الحساب غير موجود" });
    }

    const valid = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!valid) {
      return res.status(401).json({ message: "كلمة السر الحالية غير صحيحة" });
    }

    await storage.updateSystemUser(userId, {
      passwordHash: await bcrypt.hash(newPassword, 10),
      passwordPlain: newPassword, // admin-only visibility, unchanged behaviour
    } as any);

    // Audited like every other account change — the value itself is never logged.
    await logAudit({
      entityType: "system_user",
      entityId: userId,
      action: "update",
      userId,
      userName: branchSession?.displayName ?? null,
      branchId: branchSession?.branchId ?? null,
      ipAddress: req.ip ?? null,
      userAgent: req.get("user-agent") ?? null,
      newValues: { passwordChangedBySelf: true },
    });

    res.json({ ok: true });
  });

  app.post("/api/admin/settings/admin-password", isAuthenticated, async (_req, res) => {
    //  أُغلق مع دخول الطوارئ (§4.bk): لا كلمةَ مسؤولٍ مشتركة بعد اليوم تُغيَّر.
    return res.status(410).json({ message: "كلمةُ مرور المسؤول المشتركة أُغلقت — يُدار كلُّ حسابٍ من «المستخدمين»" });
  });
  
  // Update branch password
  app.post("/api/admin/settings/branch-password", isAuthenticated, async (req, res) => {
    try {
      const branchSession = (req.session as any).branchSession;
      if (!branchSession?.isAdmin) {
        return res.status(403).json({ message: "غير مصرح" });
      }
      
      const parsed = branchPasswordSchema.parse(req.body);
      const { branchId, newPassword } = parsed;
      
      // Hash and store new branch password
      const hashedPassword = await bcrypt.hash(newPassword.trim(), 10);
      await storage.setBranchPassword(branchId, hashedPassword);
      
      res.json({ success: true, message: "تم تغيير كلمة مرور الفرع بنجاح" });
    } catch (err) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0].message });
      }
      throw err;
    }
  });
  
  // Update backup email
  app.post("/api/admin/settings/backup-email", isAuthenticated, async (req, res) => {
    try {
      const branchSession = (req.session as any).branchSession;
      if (!branchSession?.isAdmin) {
        return res.status(403).json({ message: "غير مصرح" });
      }
      
      const parsed = backupEmailSchema.parse(req.body);
      const { email } = parsed;
      
      await storage.setSystemSetting("backup_email", email.trim());
      res.json({ success: true, message: "تم حفظ البريد الإلكتروني الاحتياطي" });
    } catch (err) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0].message });
      }
      throw err;
    }
  });
  
  // Get backup email (for display)
  app.get("/api/admin/settings/backup-email", isAuthenticated, async (req, res) => {
    const branchSession = (req.session as any).branchSession;
    if (!branchSession?.isAdmin) {
      return res.status(403).json({ message: "غير مصرح" });
    }
    
    const email = await storage.getSystemSetting("backup_email");
    res.json({ email: email || "" });
  });

  // ── Telegram notification settings (admin) ────────────────────────────
  // Token + chat id live in system_settings so the owner configures them from
  // the panel with no redeploy. The token is never echoed back in full.
  app.get("/api/admin/settings/telegram", isAuthenticated, async (req, res) => {
    const branchSession = (req.session as any).branchSession;
    if (!branchSession?.isAdmin) return res.status(403).json({ message: "غير مصرح" });
    const token = await storage.getSystemSetting(TELEGRAM_SETTINGS.SETTING_TOKEN);
    const chatId = await storage.getSystemSetting(TELEGRAM_SETTINGS.SETTING_CHAT_ID);
    res.json({
      hasToken: Boolean(token),
      tokenPreview: token ? `…${token.slice(-6)}` : "",
      chatId: chatId || "",
      retired: ALL_TELEGRAM_RETIRED, //  تلغرام أُوقف كلُّه (قرارُ المالك ٢٠٢٦-١٢-١٠) — البطاقةُ لا تُعرض.
    });
  });

  app.post("/api/admin/settings/telegram", isAuthenticated, async (req, res) => {
    const branchSession = (req.session as any).branchSession;
    if (!branchSession?.isAdmin) return res.status(403).json({ message: "غير مصرح" });
    if (ALL_TELEGRAM_RETIRED) return res.status(410).json({ message: TELEGRAM_RETIRED_MESSAGE });
    const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
    if (token) {
      await storage.setSystemSetting(TELEGRAM_SETTINGS.SETTING_TOKEN, token);
      // A new bot means the old chat id may belong to the old bot — re-resolve
      // on the next test instead of silently pinging the wrong chat.
      await storage.setSystemSetting(TELEGRAM_SETTINGS.SETTING_CHAT_ID, "");
    }
    const chatId = typeof req.body?.chatId === "string" ? req.body.chatId.trim() : undefined;
    if (chatId !== undefined && chatId !== "") {
      await storage.setSystemSetting(TELEGRAM_SETTINGS.SETTING_CHAT_ID, chatId);
    }
    res.json({ success: true, message: "حُفظت إعدادات تلغرام" });
  });

  app.post("/api/admin/settings/telegram/test", isAuthenticated, async (req, res) => {
    const branchSession = (req.session as any).branchSession;
    if (!branchSession?.isAdmin) return res.status(403).json({ message: "غير مصرح" });
    res.json(await testAndLink());
  });

  // Get backup status
  app.get("/api/admin/backup-status", isAuthenticated, async (req, res) => {
    const branchSession = (req.session as any).branchSession;
    if (!branchSession?.isAdmin) {
      return res.status(403).json({ message: "غير مصرح" });
    }
    
    try {
      const { getBackupStatus } = await import("./backup");
      const status = await getBackupStatus();
      res.json(status);
    } catch (error) {
      console.error("Backup status error:", error);
      res.status(500).json({ lastBackup: null, hoursAgo: null });
    }
  });

  // Send manual backup email with filter options
  app.post("/api/admin/send-backup", isAuthenticated, async (req, res) => {
    const branchSession = (req.session as any).branchSession;
    if (!branchSession?.isAdmin) {
      return res.status(403).json({ message: "غير مصرح" });
    }
    
    try {
      const { sendManualBackup } = await import("./backup");
      const { filterType = "all", branchId } = req.body;
      const filter = { 
        type: filterType as "all" | "today" | "branch" | "branch_today", 
        branchId: branchId ? Number(branchId) : undefined 
      };
      const result = await sendManualBackup(filter);
      if (result.success) {
        res.json({ 
          success: true, 
          message: `تم إرسال النسخة الاحتياطية بنجاح (${result.count} مريض - ${result.filterDescription})` 
        });
      } else {
        res.status(500).json({ success: false, message: "فشل إرسال النسخة الاحتياطية. تأكد من إعداد GMAIL_USER و GMAIL_APP_PASSWORD" });
      }
    } catch (error) {
      console.error("Backup error:", error);
      res.status(500).json({ success: false, message: "حدث خطأ أثناء إرسال النسخة الاحتياطية" });
    }
  });

  // Branch Management API - Admin only
  const createBranchSchema = z.object({
    name: z.string().min(2, "اسم الفرع مطلوب"),
    location: z.string().optional().nullable(),
    password: z.string().min(4, "كلمة المرور يجب أن تكون 4 أحرف على الأقل").optional()
  });

  const updateBranchSettingsSchema = z.object({
    branchId: z.number(),
    showPatients: z.boolean().optional(),
    showVisits: z.boolean().optional(),
    showPayments: z.boolean().optional(),
    showDocuments: z.boolean().optional(),
    showStatistics: z.boolean().optional(),
    showAccounting: z.boolean().optional(),
    showExpenses: z.boolean().optional()
  });

  // Create new branch
  app.post("/api/admin/branches", isAuthenticated, async (req, res) => {
    try {
      const branchSession = (req.session as any).branchSession;
      if (!branchSession?.isAdmin) {
        return res.status(403).json({ message: "غير مصرح" });
      }
      
      const parsed = createBranchSchema.parse(req.body);
      const { name, location, password } = parsed;
      
      // Create the branch
      const branch = await storage.createBranch({ name, location });
      
      // If password provided, set it (hashed)
      if (password) {
        const hashedPassword = await bcrypt.hash(password.trim(), 10);
        await storage.setBranchPassword(branch.id, hashedPassword);
      }
      
      // Create default settings (all visible)
      await storage.setBranchSettings(branch.id, {
        showPatients: true,
        showVisits: true,
        showPayments: true,
        showDocuments: true,
        showStatistics: true,
        showAccounting: true,
        showExpenses: true
      });
      
      res.json({ success: true, branch });
    } catch (err) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0].message });
      }
      // Check for unique constraint violation
      if ((err as any)?.code === '23505') {
        return res.status(400).json({ message: "اسم الفرع موجود مسبقاً" });
      }
      throw err;
    }
  });

  // Delete branch
  app.delete("/api/admin/branches/:id", isAuthenticated, async (req, res) => {
    const branchSession = (req.session as any).branchSession;
    if (!branchSession?.isAdmin) {
      return res.status(403).json({ message: "غير مصرح" });
    }
    
    const branchId = Number(req.params.id);
    if (isNaN(branchId)) {
      return res.status(400).json({ message: "معرف الفرع غير صالح" });
    }
    
    const result = await storage.deleteBranch(branchId);
    if (!result.success) {
      return res.status(400).json({ message: result.error });
    }
    
    res.json({ success: true, message: "تم حذف الفرع بنجاح" });
  });

  // Get branch settings (admin only)
  app.get("/api/admin/branches/:id/settings", isAuthenticated, async (req, res) => {
    const branchSession = (req.session as any).branchSession;
    if (!branchSession?.isAdmin) {
      return res.status(403).json({ message: "غير مصرح" });
    }
    
    const branchId = Number(req.params.id);
    if (isNaN(branchId)) {
      return res.status(400).json({ message: "معرف الفرع غير صالح" });
    }
    
    const settings = await storage.getBranchSettings(branchId);
    res.json(settings || {
      branchId,
      showPatients: true,
      showVisits: true,
      showPayments: true,
      showDocuments: true,
      showStatistics: true,
      showAccounting: true,
      showExpenses: true
    });
  });

  // Get current branch settings (for any authenticated user)
  app.get("/api/branch-settings", isAuthenticated, async (req, res) => {
    const branchSession = (req.session as any).branchSession;
    if (!branchSession) {
      return res.status(401).json({ message: "يرجى تسجيل الدخول أولاً" });
    }
    
    // Admin users get all features enabled by default
    if (branchSession.isAdmin) {
      return res.json({
        branchId: 0,
        showDashboard: true,
        showPatients: true,
        showPayments: true,
        showAccounting: true,
        showStatistics: true
      });
    }
    
    const branchId = branchSession.branchId;
    const settings = await storage.getBranchSettings(branchId);
    res.json({
      branchId,
      showDashboard: settings?.showDashboard ?? true,
      showPatients: settings?.showPatients ?? true,
      showPayments: settings?.showPayments ?? true,
      showAccounting: settings?.showAccounting ?? true,
      showStatistics: settings?.showStatistics ?? true
    });
  });

  // Get all branches with settings and patient counts
  app.get("/api/admin/branches/full", isAuthenticated, async (req, res) => {
    const branchSession = (req.session as any).branchSession;
    if (!branchSession?.isAdmin) {
      return res.status(403).json({ message: "غير مصرح" });
    }
    
    const allBranches = await storage.getBranches();
    const allSettings = await storage.getAllBranchSettings();
    const allPasswords = await storage.getAllBranchPasswords();
    
    const branchesWithDetails = await Promise.all(
      allBranches.map(async (branch) => {
        const settings = allSettings.find(s => s.branchId === branch.id);
        const envKey = `BRANCH_PASSWORD_${branch.id}`;
        const envPassword = process.env[envKey]?.trim() || null;
        const hasPassword = allPasswords.some(p => p.branchId === branch.id) || !!envPassword;
        const patientCount = await storage.getBranchPatientCount(branch.id);
        
        return {
          ...branch,
          patientCount,
          hasPassword,
          currentPassword: envPassword,
          settings: {
            showDashboard: settings?.showDashboard ?? true,
            showPatients: settings?.showPatients ?? true,
            showPayments: settings?.showPayments ?? true,
            showAccounting: settings?.showAccounting ?? true,
            showStatistics: settings?.showStatistics ?? true
          }
        };
      })
    );
    
    res.json(branchesWithDetails);
  });

  // Update branch settings
  app.post("/api/admin/branches/settings", isAuthenticated, async (req, res) => {
    try {
      const branchSession = (req.session as any).branchSession;
      if (!branchSession?.isAdmin) {
        return res.status(403).json({ message: "غير مصرح" });
      }
      
      const parsed = updateBranchSettingsSchema.parse(req.body);
      const { branchId, ...settingsUpdate } = parsed;
      
      const settings = await storage.setBranchSettings(branchId, settingsUpdate);
      res.json({ success: true, settings });
    } catch (err) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0].message });
      }
      throw err;
    }
  });

  //  ══ **إغلاقُ الفرع مؤقتاً وإعادةُ فتحه** (ترحيل ٠٩٤، §4.bw) — للمسؤول وحده، بسطر تدقيق ══
  app.post("/api/admin/branches/:id/closure", isAuthenticated, async (req: any, res) => {
    const bs = (req.session as any).branchSession;
    if (!bs?.isAdmin) return res.status(403).json({ message: "غير مصرح" });
    const branchId = Number(req.params.id);
    if (!Number.isInteger(branchId) || branchId <= 0) return res.status(400).json({ message: "معرف الفرع غير صالح" });
    const body = req.body ?? {};
    if (Object.keys(body).some((k) => k !== "closed") || typeof body.closed !== "boolean") {
      return res.status(400).json({ message: "المطلوب: closed صحيح أو خطأ" });
    }
    const before = await storage.getBranch(branchId);
    if (!before) return res.status(404).json({ message: "الفرع غير موجود" });
    if (Boolean((before as any).temporarilyClosed) === body.closed) return res.json({ success: true, changed: false });
    const userId = typeof bs.userId === "number" ? bs.userId : null;
    await db.update(branches).set({
      temporarilyClosed: body.closed,
      closedAt: body.closed ? new Date() : null,
      closedBy: body.closed ? userId : null,
    }).where(eq(branches.id, branchId));
    invalidateClosedBranches();
    await logAudit({
      entityType: "branch", entityId: branchId,
      action: body.closed ? "branch_temporarily_closed" : "branch_reopened",
      userId, userName: bs.displayName ?? null, branchId,
      oldValues: { temporarilyClosed: Boolean((before as any).temporarilyClosed) },
      newValues: { temporarilyClosed: body.closed },
      ipAddress: req.ip ?? null, userAgent: req.get?.("user-agent") ?? null,
    });
    res.json({ success: true, changed: true });
  });

  //  **قائمةُ شاشة الدخول** — معرّفاتُ الفروع المغلقة، و`extra` الفروعُ المفتوحة بعد الخمسة الثابتة (§4.gq) بأسمائها،
  //  بلا جلسة (الشاشةُ قبل الدخول). أسماءُ الفروع تُكتب على لافتاتها — لا سرَّ فيها.
  app.get("/api/public/closed-branches", async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const closed = await closedBranchIds();
    const fixed = new Set(Object.values(usernameToBranch).map((m) => m.branchId).filter((x): x is number => typeof x === "number"));
    const all = await storage.getBranches();
    const extra = all
      .filter((b: any) => !fixed.has(Number(b.id)) && !closed.has(Number(b.id)))
      .map((b: any) => ({ id: Number(b.id), name: String(b.name) })); //  بترتيب العرض الواحد (§4.gt) — `getBranches` مرتّبةٌ أصلاً
    res.json({ ids: Array.from(closed), extra });
  });

  // ========== System Users Management ==========
  
  // Get all system users (admin only)
  app.get("/api/admin/users", isAuthenticated, async (req, res) => {
    try {
      const branchSession = (req.session as any).branchSession;
      if (!branchSession?.isAdmin) {
        return res.status(403).json({ message: "غير مصرح" });
      }
      
      const users = await storage.getSystemUsers();
      // Remove password hashes from response
      const safeUsers = users.map(u => ({ ...u, passwordHash: undefined }));
      res.json(safeUsers);
    } catch (err) {
      throw err;
    }
  });

  // Create system user (admin only)
  app.post("/api/admin/users", isAuthenticated, async (req, res) => {
    try {
      const branchSession = (req.session as any).branchSession;
      if (!branchSession?.isAdmin) {
        return res.status(403).json({ message: "غير مصرح" });
      }
      
      const { password, ...userData } = req.body;

      // Expert capability flag: normalise to a real boolean (a "false" string
      // would be truthy). Independent of the primary role.
      if (userData.canWorkAsExpert !== undefined) {
        userData.canWorkAsExpert = userData.canWorkAsExpert === true || userData.canWorkAsExpert === "true";
      }
      if (userData.canAddExpenses !== undefined) {
        userData.canAddExpenses = userData.canAddExpenses === true || userData.canAddExpenses === "true";
      }
      // Doctor capability + the specialties it covers. An empty specialty list
      // makes the flag a no-op by design, so the two always travel together.
      if (userData.canWriteMedicalExam !== undefined) {
        userData.canWriteMedicalExam =
          userData.canWriteMedicalExam === true || userData.canWriteMedicalExam === "true";
      }
      // اعتمادُ الخصم — نفسُ التطبيع: نصُّ "false" صادقٌ لو تُرك كما ورد.
      if (userData.canApproveDiscount !== undefined) {
        userData.canApproveDiscount =
          userData.canApproveDiscount === true || userData.canApproveDiscount === "true";
      }
      // عَلَما العلاج الطبيعي (ترحيل ١٠٤) و«زيارات أقدم من ٣ أيام» (ترحيل ١٨٧) و«طلب سحب من القاصات» (ترحيل ١٨٩) — نفسُ التطبيع.
      for (const k of ["canSupervisePhysio", "canDryNeedle", "canBackdateVisits", "canRequestReserveWithdrawal", "canRequestRefund", "canViewTodaySummary", "canViewLivePhysioIncome", "canUseBionicAi", "canRequestPaymentCorrection"] as const) {
        if (userData[k] !== undefined) userData[k] = userData[k] === true || userData[k] === "true";
      }
      if (userData.medicalSpecialties !== undefined) {
        const raw = Array.isArray(userData.medicalSpecialties) ? userData.medicalSpecialties : [];
        userData.medicalSpecialties = raw.filter(isMedicalSpecialty);
      }

      if (!userData.username || userData.username.length < 1) {
        return res.status(400).json({ message: "اسم المستخدم مطلوب" });
      }
      
      if (!password || password.length < 4) {
        return res.status(400).json({ message: "كلمة المرور يجب أن تكون 4 أحرف على الأقل" });
      }
      
      //  ══ أكثرُ من دور (ترحيل ١٠٥، §4.ch) ══ `roles` مصفوفةُ النافذة؛ و`role` وحده للقارئ القديم.
      //  الأعلى يصير `role` والبقيّةُ `extraRoles` — ولا تُقبل `extraRoles` من الطلب مباشرةً.
      {
        const picked = normalizeRoles(Array.isArray(userData.roles) ? userData.roles : [userData.role]);
        delete userData.roles;
        delete userData.extraRoles;
        if (!picked) return res.status(400).json({ message: "الدور غير صالح" });
        userData.role = picked.role;
        userData.extraRoles = picked.extraRoles;
      }
      
      // Normalise branchIds: accept either a JSON array or an
      // empty/undefined value. Branch managers may belong to several
      // branches; everyone else has at most one.
      const incomingBranchIds = Array.isArray(userData.branchIds)
        ? (userData.branchIds as unknown[])
            .map((x) => Number(x))
            .filter((x) => Number.isFinite(x) && x > 0)
        : [];
      // If multi-branch is provided, the primary branchId defaults to
      // the first one for back-compat with older queries that read
      // branchId directly.
      if (incomingBranchIds.length > 0 && !userData.branchId) {
        userData.branchId = incomingBranchIds[0];
      }
      userData.branchIds = incomingBranchIds;

      // Non-admin users require a branch
      if (userData.role !== "admin" && !userData.branchId && incomingBranchIds.length === 0) {
        return res.status(400).json({ message: "الفرع مطلوب لغير المسؤولين" });
      }

      // Check if username already exists
      const existing = await storage.getSystemUserByUsername(userData.username);
      if (existing) {
        return res.status(400).json({ message: "اسم المستخدم موجود مسبقاً" });
      }

      // Hash password
      const passwordHash = await bcrypt.hash(password, 10);

      const user = await storage.createSystemUser({
        ...userData,
        passwordHash,
        passwordPlain: password, // admin-only visibility
      });

      //  أثرُ الإنشاء — الحسابُ كما حُفظ، بلا كلمة المرور (`system_user_audit.ts`).
      await logAudit({
        entityType: "system_user",
        entityId: user.id,
        action: "create",
        userId: branchSession?.userId ?? null,
        userName: branchSession?.displayName ?? null,
        newValues: auditableUser(user as any),
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
        notes: `إنشاءُ حساب الموظّف «${user.username}»`,
      });
      if (user.canRequestReserveWithdrawal) {
        await enableDecidedNotice(user.id).catch((e) => console.error("[reserve-withdrawals] notice pref failed:", e));
      }
      if (user.canRequestRefund) {
        await enableRefundDecidedNotice(user.id).catch((e) => console.error("[patient-refunds] notice pref failed:", e));
      }
      if (user.canRequestPaymentCorrection) {
        await enablePaymentCorrectionDecidedNotice(user.id).catch((e) => console.error("[payment-corrections] notice pref failed:", e));
      }

      res.json({ ...user, passwordHash: undefined, passwordPlain: undefined });
    } catch (err) {
      throw err;
    }
  });

  /**
   * **حسابُ المسؤول العام لا يُعطَّل ولا يُحذَف** (٢٠٢٦-٠٩-١٨) — رسالةٌ
   * واحدة يتقاسمها البابان الثلاثة (PATCH · DELETE · DELETE /permanent)،
   * فلا تنحرف صياغةٌ عن أخرى ولا يُنسى بابٌ منها.
   *
   * ولماذا أصلاً: تعطيلُ آخرِ حسابِ مسؤولٍ يقفل بابَ الإدارة على النظام —
   * لا مَن يُعيد تفعيله، ولا مَن يدير المستخدمين بعده. والحارسُ يُقاس على
   * **الصفّ المخزَّن** لا على الدور القادم في الطلب.
   */
  const ADMIN_ACCOUNT_PROTECTED_MESSAGE =
    "لا يمكن تعطيل حساب المسؤول العام أو حذفه نهائياً";

  // Update system user (admin only) — **also the canonical account-
  // deactivation path**: sending {isActive:false} here disables the account
  // without touching its row or any historical FK reference (audit_log,
  // employee_training_progress, medical_exams.doctor_id, …). No separate
  // "deactivate" endpoint — this reuses the same permission/update logic.
  app.patch("/api/admin/users/:id", isAuthenticated, async (req, res, next) => {
    try {
      const branchSession = (req.session as any).branchSession;
      if (!branchSession?.isAdmin) {
        return res.status(403).json({ message: "غير مصرح" });
      }
      
      const id = Number(req.params.id);
      const { password, expectedUpdatedAt, ...userData } = req.body;

      //  ══ **حفظٌ من نافذةٍ قديمة يُردّ لا يكتب فوق الجديد** (٢٠٢٦-٠٩-٢٦) ══
      //  النافذةُ ترسل وقتَ آخر حفظٍ للحساب كما رأته. فإن حُفظ بعدها — من جهازٍ
      //  آخر أو تبويبٍ آخر — يُردّ الحفظُ بدل أن يكتب قيماً قديمة فوق الجديدة
      //  (واقعةُ فروع أيوب وعناد). وغيابُ الحقل يُبقي السلوكَ القديم لغير
      //  النافذة (زرُّ التعطيل في القائمة مثلاً).
      if (expectedUpdatedAt !== undefined) {
        const current = await storage.getSystemUser(id);
        if (!current) return res.status(404).json({ message: "المستخدم غير موجود" });
        const stamp = (v: unknown) => (v == null ? null : new Date(v as any).getTime());
        if (stamp(current.updatedAt) !== stamp(expectedUpdatedAt)) {
          return res.status(409).json({
            message: "تغيّر هذا الحساب منذ فتحت النافذة — أغلقها وافتحها من جديد ثم أعد التعديل",
            code: "stale_user_edit",
          });
        }
      }

      //  ══ **ولا يُعطَّل حسابُ المسؤول العام من هنا** ═══════════════════════
      //  الشرطُ على الصفّ المخزَّن لا على الدور القادم في الطلب: طلبٌ يُنزل
      //  الدورَ ويُطفئ الحسابَ في حفظةٍ واحدة كان سيمرّ لو قِيس بالقادم وحده.
      //  **ولا يُقرأ الصفُّ إلّا حين يطلب الطلبُ تعطيلاً صريحاً** — فالتعديلُ
      //  العاديّ (اسمٌ، كلمةُ مرور، فرع) يبقى بلا استعلامٍ إضافيّ كما كان.
      if (userData.isActive === false) {
        const target = await storage.getSystemUser(id);
        if (target?.role === "admin") {
          return res.status(403).json({ message: ADMIN_ACCOUNT_PROTECTED_MESSAGE });
        }
      }

      // Expert capability flag: normalise to a real boolean when present.
      if (userData.canWorkAsExpert !== undefined) {
        userData.canWorkAsExpert = userData.canWorkAsExpert === true || userData.canWorkAsExpert === "true";
      }
      if (userData.canAddExpenses !== undefined) {
        userData.canAddExpenses = userData.canAddExpenses === true || userData.canAddExpenses === "true";
      }
      // Doctor capability + the specialties it covers. An empty specialty list
      // makes the flag a no-op by design, so the two always travel together.
      if (userData.canWriteMedicalExam !== undefined) {
        userData.canWriteMedicalExam =
          userData.canWriteMedicalExam === true || userData.canWriteMedicalExam === "true";
      }
      // اعتمادُ الخصم — نفسُ التطبيع: نصُّ "false" صادقٌ لو تُرك كما ورد.
      if (userData.canApproveDiscount !== undefined) {
        userData.canApproveDiscount =
          userData.canApproveDiscount === true || userData.canApproveDiscount === "true";
      }
      // عَلَما العلاج الطبيعي (ترحيل ١٠٤) و«زيارات أقدم من ٣ أيام» (ترحيل ١٨٧) و«طلب سحب من القاصات» (ترحيل ١٨٩) — نفسُ التطبيع.
      for (const k of ["canSupervisePhysio", "canDryNeedle", "canBackdateVisits", "canRequestReserveWithdrawal", "canRequestRefund", "canViewTodaySummary", "canViewLivePhysioIncome", "canUseBionicAi", "canRequestPaymentCorrection"] as const) {
        if (userData[k] !== undefined) userData[k] = userData[k] === true || userData[k] === "true";
      }
      if (userData.medicalSpecialties !== undefined) {
        const raw = Array.isArray(userData.medicalSpecialties) ? userData.medicalSpecialties : [];
        userData.medicalSpecialties = raw.filter(isMedicalSpecialty);
      }

      // Validate role if provided
      //  ══ أكثرُ من دور (ترحيل ١٠٥، §4.ch) ══ `roles` يستبدل الأدوارَ كلَّها؛ و`role` وحده (القارئ القديم) يغيّر الأعلى
      //  ويُبقي الإضافيةَ بعد التطبيع. ولا تُقبل `extraRoles` من الطلب مباشرةً.
      delete userData.extraRoles;
      if (Array.isArray(userData.roles) || userData.role !== undefined) {
        let input: unknown[];
        if (Array.isArray(userData.roles)) input = userData.roles;
        else {
          if (!isUserRole(userData.role)) return res.status(400).json({ message: "الدور غير صالح" });
          const current = await storage.getSystemUser(id);
          input = [userData.role, ...(Array.isArray(current?.extraRoles) ? current!.extraRoles : [])];
        }
        delete userData.roles;
        const picked = normalizeRoles(input);
        if (!picked) return res.status(400).json({ message: "الدور غير صالح" });
        userData.role = picked.role;
        userData.extraRoles = picked.extraRoles;
      }

      // Multi-branch normalisation, same shape as the create handler.
      if (userData.branchIds !== undefined) {
        const incoming = Array.isArray(userData.branchIds)
          ? (userData.branchIds as unknown[])
              .map((x) => Number(x))
              .filter((x) => Number.isFinite(x) && x > 0)
          : [];
        userData.branchIds = incoming;
        if (incoming.length > 0 && !userData.branchId) {
          userData.branchId = incoming[0];
        }
      }

      // Non-admin users require a branch (single or multi).
      //  **بالقيم الفعّالة** (٢٠٢٦-٠٩-٢٦): النافذةُ صارت ترسل ما تغيّر وحدَه،
      //  فحقلٌ غائبٌ عن الطلب يُقرأ من الصفّ المخزَّن — وإلّا رُدّ تغييرُ الدور
      //  وحده بـ«الفرع مطلوب» والفرعُ قائمٌ لم يُمَسّ.
      if (userData.role !== undefined || userData.branchId !== undefined || userData.branchIds !== undefined) {
        const stored = await storage.getSystemUser(id);
        const role = userData.role ?? stored?.role;
        const branchId = userData.branchId !== undefined ? userData.branchId : stored?.branchId;
        const branchIds = userData.branchIds !== undefined ? userData.branchIds : stored?.branchIds;
        if (role && role !== "admin" && !branchId &&
            (!Array.isArray(branchIds) || branchIds.length === 0)) {
          return res.status(400).json({ message: "الفرع مطلوب لغير المسؤولين" });
        }
      }

      // If password is being updated, hash it
      let updateData = { ...userData };
      if (password && password.length >= 4) {
        updateData.passwordHash = await bcrypt.hash(password, 10);
        updateData.passwordPlain = password; // admin-only visibility
      }
      
      // If username is being changed, check if it already exists
      if (userData.username) {
        const existing = await storage.getSystemUserByUsername(userData.username);
        if (existing && existing.id !== id) {
          return res.status(400).json({ message: "اسم المستخدم موجود مسبقاً" });
        }
      }
      
      //  ══ الصفُّ قبل الحفظ — ليُكتب ما تغيّر فعلاً بقيمته قبل وبعد ══════
      //  (٢٠٢٦-٠٩-٢٥). كانت هذه النافذةُ تغيّر الفروعَ والدورَ والصلاحياتِ
      //  وكلمةَ المرور بلا أثر، فلم يُعرَف مَن أزال فروعَ أيوب وعناد.
      const before = await storage.getSystemUser(id);
      const user = await storage.updateSystemUser(id, updateData);
      if (!user) {
        return res.status(404).json({ message: "المستخدم غير موجود" });
      }
      //  كلمةُ سرٍّ جديدة من المسؤول **حُفظت** ⟵ إيقافُ المحاولات على اسمه يُرفع (§4.ie) — بعد الحفظ لا قبله (المراجعةُ المستقلّة).
      if (updateData.passwordHash && before?.username) await clearStaffLoginLocks(before.username).catch(() => {});

      //  مفتاحُ «طلب سحب من القاصات» يُشعَل الآن ⟵ تنبيهُ قرار طلبه يُفعَّل مرّةً (§4.fy).
      if (!before?.canRequestReserveWithdrawal && user.canRequestReserveWithdrawal) {
        await enableDecidedNotice(id).catch((e) => console.error("[reserve-withdrawals] notice pref failed:", e));
      }
      //  ومفتاحُ «طلب استرجاع مبلغ لمريض» كذلك (§4.fz).
      if (!before?.canRequestRefund && user.canRequestRefund) {
        await enableRefundDecidedNotice(id).catch((e) => console.error("[patient-refunds] notice pref failed:", e));
      }
      //  ومفتاحُ «طلب تصحيح المدفوعات» كذلك (§4.hh): قرارُ طلبه يصله في تلغرام.
      if (!before?.canRequestPaymentCorrection && user.canRequestPaymentCorrection) {
        await enablePaymentCorrectionDecidedNotice(id).catch((e) => console.error("[payment-corrections] notice pref failed:", e));
      }

      const diff = userAuditDiff(before as any, user as any);
      if (!diff.empty) {
        await logAudit({
          entityType: "system_user",
          entityId: id,
          action: "update",
          userId: branchSession?.userId ?? null,
          userName: branchSession?.displayName ?? null,
          oldValues: diff.oldValues,
          newValues: diff.newValues,
          ipAddress: req.ip,
          userAgent: req.get("user-agent"),
          notes: `تعديلُ حساب الموظّف «${user.username}»`,
        });
      }

      res.json({ ...user, passwordHash: undefined, passwordPlain: undefined });
    } catch (err) {
      next(err);
    }
  });

  // ══ تعطيلٌ لا حذفٌ فعليّ (تصحيحٌ إنتاجيّ ٢٠٢٦-٠٩-١٢) ═══════════════════
  // كان هذا المسار ينادي `storage.deleteSystemUser` — حذفٌ فعليّ لصفّ
  // `system_users`. أيّ موظّفٍ حقيقيّ يحمل تاريخاً (سجلّ تدقيق، توقيعَ
  // معاينة، تقدّمَ تدريب، …) يملك واحداً على الأقلّ من ٣٢ قيداً أجنبياً
  // `NO ACTION` يشير إلى صفّه، فالحذفُ يُرفَض بخطأ قيدٍ (`23503`) — وهذا
  // الخطأ كان يُعاد رميه من معالجٍ غير متزامن بدل `next(err)`، فلا يصل وسيطُ
  // الأخطاء إليه أبداً (Express 4 لا يلتقط رفضَ الوعود تلقائياً)، ويبقى طلبُ
  // العميل معلَّقاً بلا ردٍّ إلى الأبد — «جاري الحذف» لا ينتهي أبداً. القسمُ
  // ٤.ز من هذا الملفّ (سلّة المرضى) رسم المبدأ الصحيح لبيانات لها تاريخ:
  // حالةٌ تتغيّر، لا صفٌّ يُمحى.
  //
  // فصار هذا المسار **يُعطّل الحساب** (`is_active = false`) بدل حذفه — نفسُ
  // الكتابة التي تنادي عليها نقطة PATCH أعلاه بالضبط، فلا منطقَ صلاحيةٍ أو
  // تحديثٍ ثانٍ يتكرّر هنا. **ولا `db.delete(systemUsers)` بعد اليوم في هذا
  // المسار العاديّ.** أُبقي على هذا الباب بمساره القديم (`DELETE`) توافقاً
  // رجعياً مع أيّ عميلٍ بائت لم يحمّل النسخة الجديدة بعد — الواجهةُ الحالية
  // تنادي PATCH مباشرةً (أعلاه) لا هذا المسار.
  //
  // والحسابُ المعطَّل **يبقى مرفوضاً فوراً**: تسجيلُ الدخول يفحص `isActive`
  // أصلاً (أعلى هذا الملفّ)، وتحديثُ الصلاحيات الحيّ (مطلع `registerRoutes`)
  // يقطع أيّ جلسةٍ مفتوحة لحسابٍ صار `isActive === false` على أوّل طلبٍ
  // لاحق — بلا حاجةٍ لأيّ منطقٍ جديد هنا.
  app.delete("/api/admin/users/:id", isAuthenticated, async (req, res, next) => {
    //  ══ تشخيصٌ مؤقّت (٢٠٢٦-٠٩-١٢) — راجع server/diagnostics/request_timing.ts.
    //  باقٍ عمداً بعد هذا الإصلاح للتحقّق الإنتاجيّ أنّ المسار لم يعد يتعلّق.
    diagRouteHandlerReached(req);
    try {
      const branchSession = (req.session as any).branchSession;
      if (!branchSession?.isAdmin) {
        return res.status(403).json({ message: "غير مصرح" });
      }

      const id = Number(req.params.id);
      //  نفسُ حارس المسؤول العام في مسار PATCH — هذا البابُ يفعل الشيءَ نفسَه
      //  (تعطيلاً) فيلزمه الحارسُ نفسُه، وإلّا صار منفذاً حوله.
      const target = await storage.getSystemUser(id);
      if (target?.role === "admin") {
        return res.status(403).json({ message: ADMIN_ACCOUNT_PROTECTED_MESSAGE });
      }
      diagPhase(req, "before_deactivate_system_user");
      const user = await storage.updateSystemUser(id, { isActive: false });
      diagPhase(req, "after_deactivate_system_user");
      if (!user) {
        diagPhase(req, "before_response");
        return res.status(404).json({ message: "المستخدم غير موجود" });
      }
      //  أثرُ التعطيل — بالشكل نفسِه الذي يكتبه التعطيلُ من نافذة التعديل.
      const diff = userAuditDiff(target as any, user as any);
      if (!diff.empty) {
        await logAudit({
          entityType: "system_user",
          entityId: id,
          action: "update",
          userId: branchSession?.userId ?? null,
          userName: branchSession?.displayName ?? null,
          oldValues: diff.oldValues,
          newValues: diff.newValues,
          ipAddress: req.ip,
          userAgent: req.get("user-agent"),
          notes: `تعطيلُ حساب الموظّف «${user.username}»`,
        });
      }
      diagPhase(req, "before_response");
      res.json({ success: true, deactivated: true });
    } catch (err) {
      next(err);
    }
  });

  /**
   * حذفٌ نهائيٌّ لحساب موظّف — **بابٌ منفصلٌ صريح** (٢٠٢٦-٠٩-١٨).
   *
   * ══ لماذا بابٌ ثانٍ لا تعديلٌ للأوّل ═════════════════════════════════════
   * مسارُ `DELETE /api/admin/users/:id` أعلاه **يُعطّل ولا يحذف** — وذاك
   * تصحيحٌ إنتاجيٌّ مقصود (٢٠٢٦-٠٩-١٢) يحرسه `test:admin-user-lifecycle`.
   * فالحذفُ النهائيُّ يحتاج نيّةً صريحة لا يمكن أن تقع بالسهو، ومسارٌ باسمه
   * (`/permanent`) هو تلك النيّة. **ولا حرفَ يتغيّر في مسار التعطيل.**
   *
   * ══ ولا كاسكيد ولا تنظيفَ سجلّاتٍ مرتبطة ════════════════════════════════
   * ينادي دالّةَ الحذف القائمة في المستودع (سطرُ `DELETE` واحدٌ على
   * `system_users` وحدَه، بلا لمسِ جدولٍ آخر). فإن كان للموظّف تاريخٌ —
   * سطرُ تدقيق، تقدّمُ تدريب، معاينةٌ وقّعها، مقالةُ معرفةٍ أنشأها، أيٌّ من
   * القيود الأجنبية `NO ACTION` المشيرة إلى صفّه — **ترفض القاعدةُ الحذفَ
   * بـ`23503`، فيُترجَم إلى ٤٠٩ بالعربية ولا يُحذَف شيء ولا يُنظَّف شيء.**
   * والتاريخُ أثمنُ من صفّ الحساب: بابُ الخروج يبقى «معطَّل».
   *
   * ══ وثلاثةُ حُرّاسٍ قبل أيّ كتابة ════════════════════════════════════════
   * (١) **المسؤولُ العام وحده** يفتح الباب — كبقيّة عائلة `/api/admin/*`.
   * (٢) **ولا يُحذَف حسابٌ دورُه `admin` إطلاقاً** — لا تعطيلاً ولا حذفاً
   *     (نفسُ الحارس في مسار التعديل)، فلا يُقفَل النظامُ على نفسه.
   * (٣) **ولا يُحذَف حسابٌ فعّال**: التعطيلُ أوّلاً قرارٌ منفصل يسبق الهدم،
   *     فلا تمحو ضغطةٌ واحدة حساباً يعمل. (والشاشةُ تُظهر الزرَّ للمعطَّل
   *     وحده — وهذا الحارسُ يجعلها حقيقةً في الخادم لا عرضاً فقط.)
   */
  app.delete("/api/admin/users/:id/permanent", isAuthenticated, async (req, res, next) => {
    try {
      const branchSession = (req.session as any).branchSession;
      if (!branchSession?.isAdmin) {
        return res.status(403).json({ message: "غير مصرح" });
      }

      //  معرّفٌ مشوَّه يُردّ صراحةً ولا يُقرأ رقماً بالسهو (`parseInt("7x")`
      //  تُرجع ٧ صامتةً — درسُ نقاط المعرفة، ٤.n).
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ message: "معرّف المستخدم غير صالح" });
      }

      const user = await storage.getSystemUser(id);
      if (!user) {
        return res.status(404).json({ message: "المستخدم غير موجود" });
      }
      if (user.role === "admin") {
        return res.status(403).json({ message: ADMIN_ACCOUNT_PROTECTED_MESSAGE });
      }
      if (user.isActive !== false) {
        return res.status(409).json({
          message: "عطّل الحساب أولاً ثم احذفه نهائياً.",
        });
      }

      try {
        await storage.deleteSystemUser(id);
      } catch (err: any) {
        //  ══ **قيدٌ أجنبيّ ⟶ لا شيءَ يُحذَف ولا شيءَ يُنظَّف** ═══════════
        //  `DELETE` واحدةٌ على صفٍّ واحد: رفضُها يعني صفرَ كتابة بحكم
        //  الذرّية، فلا نصفَ حذف. والرسالةُ تقول البديلَ لا نصَّ Postgres.
        if (String(err?.code) === "23503") {
          return res.status(409).json({
            message: "لا يمكن حذف هذا الموظف نهائياً لوجود سجل مرتبط به. يمكنك إبقاء الحساب معطلاً.",
          });
        }
        throw err;
      }

      //  الفعلُ الوحيدُ الذي لا رجعةَ فيه في إدارة المستخدمين — فلا يقع بلا
      //  شاهد. و`entity_id` رقمٌ مجرَّد لا مفتاحٌ أجنبيّ، فالسطرُ يبقى مقروءاً
      //  بعد زوال الصفّ. و`logAudit` بلا معاملةٍ تبتلع خطأها وتسجّله، فلا
      //  تقلب حذفاً وقع إلى خطأٍ للمستخدم.
      await logAudit({
        entityType: "system_user",
        entityId: id,
        action: "delete",
        userId: branchSession?.userId ?? null,
        userName: branchSession?.displayName ?? null,
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
        notes: `حذفٌ نهائيّ لحساب الموظّف «${user.username}» (${user.displayName || "بلا اسمٍ معروض"})`,
      });

      res.json({ success: true, deleted: true });
    } catch (err) {
      next(err);
    }
  });

  // Export all patients to CSV (admin only)
  app.get("/api/admin/export/patients", isAuthenticated, async (req, res) => {
    try {
      const branchSession = (req.session as any).branchSession;
      if (!branchSession?.isAdmin) {
        return res.status(403).json({ message: "غير مصرح" });
      }
      
      const patients = await storage.getPatients();
      const branches = await storage.getBranches();
      const branchMap = new Map(branches.map(b => [b.id, b.name]));
      
      // CSV header with Arabic column names
      const headers = [
        "رقم المريض",
        "الاسم",
        "العمر",
        "رقم الهاتف",
        "العنوان",
        "الجهة المحول منها",
        "الحالة الطبية",
        "الفرع",
        "الوزن",
        "الطول",
        "سبب الإصابة",
        "تاريخ الإصابة",
        "ملاحظات عامة",
        "حالة بتر",
        "موقع البتر",
        "نوع الطرف",
        "نوع السليكون",
        "حجم السليكون",
        "نظام التعليق",
        "نوع القدم",
        "حجم القدم",
        "نوع مفصل الركبة",
        "حالة علاج طبيعي",
        "نوع المرض",
        "نوع العلاج",
        "مساند طبية",
        "نوع المسند",
        "جهة الإصابة",
        "التكلفة الإجمالية",
        "تاريخ التسجيل"
      ];
      
      // Build CSV rows
      const rows = patients.map(p => [
        p.id,
        p.name,
        p.age || "",
        p.phone || "",
        p.address || "",
        p.referralSource || "",
        //  أقسامُه الحاليّة من أعلامه — لا رمزُ التسجيل الذي لا يتحدّث (البند ٣١).
        patientDepartmentsLabel(p),
        branchMap.get(p.branchId) || "",
        p.weight || "",
        p.height || "",
        p.injuryCause || "",
        p.injuryDate || "",
        p.generalNotes || "",
        p.isAmputee ? "نعم" : "لا",
        p.amputationSite || "",
        p.prostheticType || "",
        p.siliconType || "",
        p.siliconSize || "",
        p.suspensionSystem || "",
        p.footType || "",
        p.footSize || "",
        p.kneeJointType || "",
        p.isPhysiotherapy ? "نعم" : "لا",
        p.diseaseType || "",
        p.treatmentType || "",
        p.isMedicalSupport ? "نعم" : "لا",
        p.supportType || "",
        p.injurySide || "",
        p.totalCost || 0,
        p.createdAt ? new Date(p.createdAt).toLocaleDateString("ar-IQ-u-nu-latn") : ""
      ]);
      
      // Escape CSV values
      //  **والأرقامُ لاتينية في الملفّ المصدَّر** (§4.hg) — ما كتبه الموظّفون بأرقامٍ هنديّة في القاعدة يخرج 0-9.
      const escapeCSV = (val: any) => {
        const str = toEnglishDigits(String(val));
        if (str.includes(",") || str.includes('"') || str.includes("\n")) {
          return `"${str.replace(/"/g, '""')}"`;
        }
        return str;
      };
      
      // Generate CSV content with BOM for Arabic support
      const BOM = "\uFEFF";
      const csvContent = BOM + [
        headers.join(","),
        ...rows.map(row => row.map(escapeCSV).join(","))
      ].join("\n");
      
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", "attachment; filename=patients_export.csv");
      res.send(csvContent);
    } catch (err) {
      throw err;
    }
  });

  // Branches
  app.get(api.branches.list.path, isAuthenticated, async (req, res) => {
    const branches = await storage.getBranches();
    //  **`offersPhysio`** (§4.da): في الفرع علاجٌ طبيعيّ — به يظهر خيارُ «علاج طبيعي» في «إضافة مريض» (بغداد وذي قار اليوم).
    const physio = await physioOfferingBranchIds();
    res.json(branches.map((b) => ({ ...b, offersPhysio: physio.has(b.id) })));
  });

  // Patients
  app.get(api.patients.list.path, isAuthenticated, async (req, res) => {
    const ctx = getUserContext(req);
    const branchSession = (req.session as any)?.branchSession;
    //  ══ `canViewPatients` — لم تكن هذه النقطة تتحقّق من أيّ عَلَمٍ إطلاقاً
    //  (إصلاحٌ 2026-09-02): تثبيتُ الفرع فقط. صار العَلَمُ (يُقرأ حيّاً على
    //  كل طلب) شرطاً لازماً هنا، بلا استثناءٍ من الدور.
    const canView = ctx.isAdmin || Boolean(branchSession?.permissions?.canViewPatients);
    if (!canView) return res.status(403).json({ message: "ليس لديك صلاحية عرض المرضى" });

    const branchId = ctx.role === 'admin' ? undefined : ctx.branchId;
    const patients = await storage.getPatients(branchId);
    const patientIds = patients.map(p => p.id);

    // Batch-fetch visits, payments and merge aliases to avoid N+1 queries.
    // الأسماءُ البديلة تُجلب لمفاتيح هذه القائمة وحدها — وهي ما مرّ بتثبيت
    // الفرع أعلاه، فلا يتّسع نطاقٌ ولا يُقرأ مريضٌ لم يُقرأ.
    const [allVisits, allPayments, aliasByPatient, caseTypesByPatient] = await Promise.all([
      storage.getVisitsByPatientIds(patientIds),
      storage.getPaymentsByPatientIds(patientIds),
      aliasCodesByPatient(patientIds),
      //  دليلُ الانتماء للقسم. الأعلامُ وحدها تُخطئ: حالةٌ تُخلَق أيضاً من
      //  أمر تصنيع أو دفعةٍ موسومة، فمريضٌ بلا أعلامٍ قد يحمل حالةً حقيقية.
      storage.getCaseTypesByPatientIds(patientIds),
    ]);

    const visitsByPatient = new Map<number, typeof allVisits>();
    for (const v of allVisits) {
      const arr = visitsByPatient.get(v.patientId);
      if (arr) arr.push(v);
      else visitsByPatient.set(v.patientId, [v]);
    }

    const paymentsByPatient = new Map<number, typeof allPayments>();
    for (const p of allPayments) {
      const arr = paymentsByPatient.get(p.patientId);
      if (arr) arr.push(p);
      else paymentsByPatient.set(p.patientId, [p]);
    }

    //  ══ `canViewPayments` — دفعاتٌ لا تصل لمن لا يملك عرضَها (إصلاحٌ
    //  2026-09-02) ══════════════════════════════════════════════════════
    //  حذفُ الحقل لا تصفيره: عمودٌ غائبٌ عن الردّ لا صفرٌ يُوهم بحقيقةٍ
    //  مالية — مَن يستهلك `.payments` في الواجهة يقرؤها `|| []` أو `?? []`
    //  أصلاً، فلا شيء ينكسر، ولا رقمَ مالياً كاذباً يظهر.
    const canViewPayments = ctx.isAdmin || Boolean(branchSession?.permissions?.canViewPayments);

    const patientsWithRelations = patients.map(patient => ({
      ...patient,
      visits: visitsByPatient.get(patient.id) || [],
      ...(canViewPayments ? { payments: paymentsByPatient.get(patient.id) || [] } : {}),
      caseTypes: caseTypesByPatient.get(patient.id) || [],
      //  يُحذف الحقل حين لا أسماء بديلة — والغالبية كذلك، فلا يثقل الردّ.
      ...(aliasByPatient.has(patient.id)
        ? { aliasCodes: aliasByPatient.get(patient.id) } : {}),
    }));

    res.json(patientsWithRelations);
  });

  // Lean, PAGINATED patients registry — powers the سجل المرضى page.
  // Unlike /api/patients (which ships every patient with ALL visits and
  // payments), this returns one small page of table-ready rows with a
  // payments SUM, so the registry opens fast no matter how many patients
  // exist. Filtering (search / branch / visit-date) runs in SQL.
  //  بحثُ المنتقيات — صفوفٌ خفيفة بنطاق السجلّ (§4.ig). قبل `/api/patients/:id` كي لا يُقرأ «search» رقماً.
  registerPatientSearchRoute(app, isAuthenticated);

  app.get("/api/patients/registry", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = Boolean(branchSession?.isAdmin);
    //  ══ `canViewPatients` — لم تكن هذه النقطة تتحقّق من أيّ عَلَمٍ إطلاقاً
    //  (إصلاحٌ 2026-09-02): تثبيتُ الفرع فقط. صار العَلَمُ (يُقرأ حيّاً على
    //  كل طلب) شرطاً لازماً هنا، بلا استثناءٍ من الدور.
    const canView = isAdmin || Boolean(branchSession?.permissions?.canViewPatients);
    if (!canView) return res.status(403).json({ message: "ليس لديك صلاحية عرض المرضى" });
    //  ══ `canViewPayments` — «المبلغ المدفوع» لا يصل لمن لا يملك عرضَه ══
    //  يُحذف الحقلُ من كل صفّ لا يُصفَّر — راجع تعليق `totalPaid` أدناه.
    const canViewPayments = isAdmin || Boolean(branchSession?.permissions?.canViewPayments);

    const page = Math.max(1, parseInt(String(req.query.page)) || 1);
    const pageSize = Math.min(10000, Math.max(1, parseInt(String(req.query.pageSize)) || 25));
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const visitDate = typeof req.query.visitDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.visitDate)
      ? req.query.visitDate : null;
    //  **أقسامُ التصدير** (طلبُ المالك ٢٠٢٦-٠٩-٢٧): يختار الموظّفُ قبل التصدير قسماً أو قسمين —
    //  `services=physiotherapy,prosthetic`. وغيابُها (أو الثلاثة معاً، فالنافذةُ لا ترسلها حينئذٍ) = الكلّ.
    const services = Array.from(new Set(String(req.query.services ?? "").split(",").map((x) => x.trim())))
      .filter(isPatientService);
    //  **فترةُ التصدير** (طلبُ المالك ٢٠٢٦-٠٩-٢٨): `activeFrom`/`activeTo` (YYYY-MM-DD، يومان من أيام بغداد شاملان) —
    //  مَن كان له نشاطٌ في الفترة (المصادرُ الستّة نفسُها)، ومع `services` نشاطُ ذلك القسم وحده. وتتقدّم على `visitDate`
    //  (اليومُ الواحد فترةٌ طرفاها واحد)، ويتقدّم عليهما البحث كما كان. وطرفان مقلوبان يُرتَّبان لا يُردّان.
    const isYmd = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
    const activeRange = isYmd(req.query.activeFrom) && isYmd(req.query.activeTo)
      ? (req.query.activeFrom <= req.query.activeTo
          ? { from: req.query.activeFrom, to: req.query.activeTo }
          : { from: req.query.activeTo, to: req.query.activeFrom })
      : null;

    //  **والمحذوفُ لا يظهر في السجلّ** (ترحيل ٠٦٨) — لا في الصفحة ولا في
    //  العدّاد ولا في نتيجة بحثٍ باسمٍ أو رمز. وبابُه «المحذوفات» وحدها.
    const conditions: any[] = [activePatientDrizzle()];
    //  **نطاقُ النشاط** (طلبُ المالك ٢٠٢٦-١٢-٠٦): «حسب التاريخ» والفترةُ وآخرُ سبب حضور تُعدّ ما وقع **في هذا الفرع** —
    //  فجلسةُ الناصرية لمريضٍ مُتاحٍ لكربلاء لا تُدخله «مرضى اليوم» في كربلاء. فرعُ جلسة الموظّف، أو فرعُ المسؤول المختار؛
    //  و`null` للمسؤول على «كل الفروع» (كلُّ نشاطٍ كما كان). **والظهورُ في السجلّ بلا تاريخ لم يتغيّر** — الملفُّ مُتاحٌ كاملاً.
    const adminBranch = isAdmin && req.query.branchId && req.query.branchId !== "all" ? parseInt(String(req.query.branchId)) : NaN;
    const activityScope: number[] | null = !isAdmin
      ? [branchSession?.branchId ?? -1]
      : (Number.isFinite(adminBranch) ? [adminBranch] : null);
    if (!isAdmin) {
      //  Non-admins are pinned to their own branch — **وإلى كلّ ملفٍّ أُتيح
      //  لفرعهم صراحةً** (ترحيل ٠٨٠). فمريضُ كربلاء المُتاحُ لذي قار يظهر
      //  في سجلّ ذي قار كاملاً — في الأطراف والمساند والعلاج الطبيعي سواء،
      //  بلا تفرقةٍ بين الأقسام. **وفرعُ تسجيله لا يتغيّر بذلك بحرف.**
      conditions.push(patientVisibleToScopeSql([branchSession?.branchId ?? -1]));
    } else if (!search && req.query.branchId && req.query.branchId !== "all") {
      //  **والمسؤولُ يرى الفرعَ كما يراه موظّفوه** (طلبُ المالك ٢٠٢٦-١١-٢٠ — §4.gr التكملة): المسجَّلون فيه **والمُتاحُ له**،
      //  بشرط الموظّف نفسِه (`patientVisibleToScopeSql`) — كان فرعَ التسجيل وحده فغاب مرضى القسمين عن «مركز بغداد للعلاج الطبيعي».
      const b = parseInt(String(req.query.branchId));
      if (Number.isFinite(b)) conditions.push(patientVisibleToScopeSql([b]));
    }
    // ══ البحث برمز المريض (ترحيل ٠٥٢) ═════════════════════════════════
    // الرمز مقصودٌ بذاته: مَن يكتب WB-01629 لا يريد اسماً يحوي هذا النصّ.
    // فيُطبَّع أوّلاً (wb00042 · WB 00042 · ٠٠٠٤٢ ⟶ WB-00042)، ثمّ يُطابَق
    // على الرمز الحالي **وعلى الأسماء البديلة** — فرمزُ ملفٍّ دُمج ما زال
    // بيد صاحبه ويجب أن يصل إلى الملفّ الباقي.
    //
    // **ولا يتخطّى شيئاً من الحراسة**: الشرط يُضاف إلى نفس `conditions`
    // التي تحمل تثبيت الفرع لغير المسؤول. فمعرفة الرمز لا تُخرج موظّفاً من
    // فرعه — تماماً كالبحث بالاسم.
    // ══ البحث الموحَّد (ترحيل ٠٥٤) ═════════════════════════════════════
    // كان ثلاثة مسارات لا واحد: الرمز وحده، ثم `ILIKE` بتطبيعٍ جزئي، ثم لا
    // شيء. فالموظّف يكتب «احمذ» فلا يجد «أحمد»، ويكتب «٠٧٧٠» فلا يجد شيئاً.
    //
    // والآن شرطٌ واحد ورتبةٌ واحدة — **بنفس سلّم `shared/patient_search.ts`**
    // فما يتصدّر هنا يتصدّر في القوائم المحمَّلة في المتصفّح.
    //
    // **ولا يتخطّى شيئاً من الحراسة**: يُضاف إلى نفس `conditions` التي تحمل
    // تثبيت الفرع لغير المسؤول. فمعرفةُ الرمز أو الاسم لا تُخرج موظّفاً من
    // فرعه — تماماً كما كان.
    let searchRank: any = null;
    let searchTie: any = null;
    if (search) {
      const trigram = await hasTrigram(db);
      const built = buildPatientSearch(search, { trigram });
      conditions.push(built.where);
      searchRank = built.rank;
      searchTie = searchTieBreaker(search, { trigram });
    } else if (activeRange) {
      conditions.push(services.length
        ? or(...services.map((sv) => patientActiveBetweenForService(activeRange.from, activeRange.to, sv, activityScope)))!
        : patientActiveBetween(activeRange.from, activeRange.to, activityScope));
    } else if (visitDate) {
      // ══ **«مرضى اليوم» تعني نشاطاً حقيقياً لا صفَّ زيارة** ═══════════
      //  كان الشرط يسأل جدول الزيارات وحده، والزيارةُ صفٌّ يُنشئه الموظّف
      //  بيده — فمريضٌ جاء اليوم واشترى ودفع ووقّع الطبيبُ معاينته يختفي
      //  من القائمة إن لم يفتح له أحدٌ زيارة. والموظّفُ الذي يرى ذلك يخترع
      //  زيارةً ليُظهره، فيتلوّث الجدولُ الذي تُبنى عليه كلُّ إحصاءة.
      //
      //  والتعريفُ الآن في `patient_activity` وحده — **يستعمله العدّادُ
      //  والصفوفُ معاً** لأنه شرطٌ واحد على `patients` نفسها، فلا يفترقان.
      //  وبقسمٍ: نشاطُ اليوم **من ذلك القسم** — لا نشاطٌ ما لمريضٍ يحمل القسمَ في ملفّه.
      conditions.push(services.length
        ? or(...services.map((sv) => patientActiveOnDateForService(visitDate, sv, activityScope)))!
        : patientActiveOnDate(visitDate, activityScope));
    }
    if (services.length && !((visitDate || activeRange) && !search)) {
      conditions.push(or(...services.map((sv) => patientHasService(sv)))!);
    }
    const where = conditions.length ? and(...conditions) : sql`TRUE`;

    const [[{ count }], rows] = await Promise.all([
      db.select({ count: sql<number>`COUNT(*)::int` }).from(patients).where(where),
      db.select({
        id: patients.id, patientCode: patients.patientCode,
        name: patients.name, phone: patients.phone, age: patients.age,
        branchId: patients.branchId, medicalCondition: patients.medicalCondition,
        isAmputee: patients.isAmputee, isPhysiotherapy: patients.isPhysiotherapy,
        isMedicalSupport: patients.isMedicalSupport, amputationSite: patients.amputationSite,
        supportType: patients.supportType, diseaseType: patients.diseaseType,
        patientClassification: patients.patientClassification, totalCost: patients.totalCost,
        createdAt: patients.createdAt,
      }).from(patients).where(where)
        //  عند البحث: الأدقّ أوّلاً ثم الأقرب تشابهاً ثم الأحدث.
        //  وبلا بحث: **ترتيب السجلّ كما كان حرفاً بحرف** — الأحدث أوّلاً.
        .orderBy(...(searchRank
          ? [sql`${searchRank} ASC`, searchTie, sql`${patients.createdAt} DESC NULLS LAST`]
          : [sql`${patients.createdAt} DESC NULLS LAST`]))
        .limit(pageSize).offset((page - 1) * pageSize),
    ]);

    // Payment totals for just this page — one grouped query.
    const ids = rows.map((r) => r.id);
    const paidByPatient = new Map<number, number>();
    if (ids.length > 0) {
      const sums = await db.execute(sql`
        SELECT patient_id, COALESCE(SUM(amount), 0)::int AS total
        FROM payments WHERE patient_id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
        GROUP BY patient_id
      `);
      for (const r of sums.rows as any[]) paidByPatient.set(Number(r.patient_id), Number(r.total));
    }

    //  ══ **مالُ الأقسام المختارة وحدها** (طلبُ المالك ٢٠٢٦-٠٩-٢٩ — تصديرُ السجلّ بالقسم) ═══════════════════════
    //  تصديرُ «علاج طبيعي» كان يُخرج كلفةَ الملفّ كلِّه ومدفوعَه كلَّه — مالَ الأطراف والمساند معه. فحين يُختار قسمٌ أو
    //  قسمان: **الكلفةُ** = كلفُ حالات تلك الأقسام (`patient_cases.cost`)، **والمدفوعُ** = الدفعاتُ الموسومةُ بحالةٍ منها
    //  (`payments.case_id`). ومريضٌ أقسامُه كلُّها داخل الاختيار يبقى على رقمَيه الكاملين حرفاً (كلفةُ الملفّ وكلُّ ما دفع) —
    //  فلا تُسقَط دفعةٌ قديمةٌ بلا وسمٍ عن مريضِ قسمٍ واحد. والنتيجةُ `scopedCost`/`scopedPaid` بجوار الكاملين لا بدلهما.
    const scopedMoney = new Map<number, { cost: number; paid: number }>();
    if (ids.length > 0 && services.length > 0 && services.length < 3) {
      const idList = sql.join(ids.map((id) => sql`${id}`), sql`, `);
      const sel = sql.join(services.map((x) => sql`${x}`), sql`, `);
      const m = await db.execute(sql`
        SELECT p.id AS patient_id,
               COALESCE((SELECT SUM(pc.cost) FROM patient_cases pc
                          WHERE pc.patient_id = p.id AND pc.case_type IN (${sel})), 0)::bigint AS cost,
               COALESCE((SELECT SUM(py.amount) FROM payments py JOIN patient_cases pc ON pc.id = py.case_id
                          WHERE py.patient_id = p.id AND pc.case_type IN (${sel})), 0)::bigint AS paid,
               NOT EXISTS (SELECT 1 FROM patient_cases pc
                            WHERE pc.patient_id = p.id AND pc.case_type NOT IN (${sel})) AS all_inside
          FROM patients p WHERE p.id IN (${idList})
      `);
      for (const r of m.rows as any[]) {
        if (r.all_inside === true) continue; //  أقسامُه كلُّها في الاختيار ⟵ الرقمان الكاملان.
        scopedMoney.set(Number(r.patient_id), { cost: Number(r.cost), paid: Number(r.paid) });
      }
    }

    //  ══ **آخرُ سبب حضور** لتصدير السجلّ (طلبُ المالك ٢٠٢٦-١٠-٢٦، §4.fq) — بطلبه وحده (`lastVisit=1`)، فلا يثقل الشاشة ══
    //  آخرُ زيارةٍ حضوريّة (غيرُ محذوفة، ولا «خدمة جديدة» ولا «إضافة نوع حالة») **من الأقسام المختارة** حين يُختار قسمٌ أو قسمان
    //  (قسمُ الزيارة من خيطها كالتقرير اليوميّ — وزيارةٌ بلا قسمٍ لا تُنسَب بالتخمين)، **وفي الفترة** حين تُعطى (يومُ بغداد، والطرفان شاملان).
    const lastVisitByPatient = new Map<number, { reason: string | null; at: unknown }>();
    if (req.query.lastVisit === "1" && ids.length > 0) {
      const idList = sql.join(ids.map((id) => sql`${id}`), sql`, `);
      const inServices = services.length > 0 && services.length < 3
        ? sql`AND pc.case_type IN (${sql.join(services.map((x) => sql`${x}`), sql`, `)})` : sql``;
      const inPeriod = activeRange
        ? sql`AND ((v.visit_date AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Baghdad')::date BETWEEN ${activeRange.from}::date AND ${activeRange.to}::date`
        : sql``;
      const last = await db.execute(sql`
        SELECT DISTINCT ON (v.patient_id) v.patient_id, v.visit_date, v.details, pc.case_type
          FROM visits v
          LEFT JOIN patient_cases pc ON pc.id = v.case_id
         WHERE v.patient_id IN (${idList})
           AND v.deleted_at IS NULL
           AND COALESCE(v.details, '') <> ALL(string_to_array(${NON_ATTENDANCE_VISIT_DETAILS.join(",")}::text, ','))
           ${inServices} ${inPeriod}
           ${activityScope ? sql`AND v.branch_id IN (${sql.join(activityScope.map((b) => sql`${b}`), sql`, `)})` : sql``}
         ORDER BY v.patient_id, v.visit_date DESC, v.id DESC
      `);
      for (const r of last.rows as any[]) {
        lastVisitByPatient.set(Number(r.patient_id), { reason: visitReasonLabel(r.details, r.case_type), at: r.visit_date });
      }
    }

    // ══ إسنادُ الخبير الفعّال لأجهزة هذه الصفحة ═══════════════════════
    // استعلامٌ واحد إضافي لمرضى الصفحة الظاهرة — لا واحدٌ لكل صفّ.
    //
    // و**البناء الأولي وحده**: أمرُ الصيانة له خبيرٌ أيضاً، لكنه عملٌ على
    // جهازٍ قائم لا إسنادُ تصنيعٍ لجهازٍ يُبنى. فاحتسابُه هنا كان سيخفي زرَّ
    // التخصيص عن مريضٍ ينتظره، ويقول «تم إسناد الطرف» لطرفٍ لم يُسنَد.
    //
    // والمنتهي لا يُحتسب: أمرٌ سُلّم أو أُلغي ليس إسناداً قائماً.
    const assignmentsByPatient = new Map<number, any[]>();
    if (ids.length > 0) {
      const assigns = await db.execute(sql`
        SELECT wo.id, wo.patient_id, wo.service_type, wo.device_episode_id,
               wo.expert_user_id, wo.status, wo.current_stage,
               u.display_name AS expert_name
          FROM prosthetic_work_orders wo
          LEFT JOIN system_users u ON u.id = wo.expert_user_id
         WHERE wo.patient_id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
           AND wo.status NOT IN ('completed', 'cancelled')
           AND COALESCE(wo.purpose, 'initial_build') = 'initial_build'
         ORDER BY wo.id
      `);
      for (const r of assigns.rows as any[]) {
        const pid = Number(r.patient_id);
        const list = assignmentsByPatient.get(pid) ?? [];
        list.push({
          serviceType: String(r.service_type),
          workOrderId: Number(r.id),
          deviceEpisodeId: r.device_episode_id === null ? null : Number(r.device_episode_id),
          expertUserId: r.expert_user_id === null ? null : Number(r.expert_user_id),
          expertName: r.expert_name ?? null,
          status: String(r.status),
          currentStage: String(r.current_stage),
        });
        assignmentsByPatient.set(pid, list);
      }
    }

    //  ══ **الفروعُ المُتاحُ لها الملفّ** (طلبُ المالك ٢٠٢٦-١١-٢٠ بعد فصل «مركز بغداد للعلاج الطبيعي» — §4.gr) ══
    //  عمودُ «فرع» كان فرعَ التسجيل وحده، فمريضُ القسمين في بغداد لا يقول إنّ علاجَه الطبيعيّ في المركز. استعلامٌ واحد
    //  لمرضى الصفحة، بترتيب المنح (الأقدمُ أوّلاً) كرأس الملفّ، وفرعُ التسجيل يُستبعد هنا وفي الواجهة (`patientHeaderBranches`).
    //  **عرضٌ لا نطاق**: الشرطُ الذي يحدّد مَن يظهر لم يتغيّر بحرف.
    const sharedByPatient = new Map<number, number[]>();
    if (ids.length > 0) {
      const shared = await db.execute(sql`
        SELECT pba.patient_id, pba.branch_id
          FROM patient_branch_access pba
          JOIN patients p ON p.id = pba.patient_id
         WHERE pba.patient_id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
           AND pba.branch_id IS DISTINCT FROM p.branch_id
         ORDER BY pba.patient_id, pba.granted_at, pba.id
      `);
      for (const r of shared.rows as any[]) {
        const pid = Number(r.patient_id);
        const list = sharedByPatient.get(pid) ?? [];
        if (!list.includes(Number(r.branch_id))) list.push(Number(r.branch_id));
        sharedByPatient.set(pid, list);
      }
    }

    //  ══ **«لديه تطبيق المريض»** (طلبُ المالك ٢٠٢٦-١٢-٠٥ — §4.id التكملة ٩): إشارةٌ صغيرة بجانب الاسم ══
    //  بتعريف مستلمي الرسالة الجماعية نفسِه (`portalAppInstalledSql`) — استعلامٌ واحد لمرضى الصفحة. **عرضٌ لا نطاق**.
    const appInstalled = new Set<number>();
    if (ids.length > 0) {
      const app = await db.execute(sql`
        SELECT p.id FROM patients p
         WHERE p.id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)}) AND ${portalAppInstalledSql("p")}`);
      for (const r of app.rows as any[]) appInstalled.add(Number(r.id));
    }

    // Tab-badge counts: patients in the selected branch scope, and of those,
    // patients with a visit on the selected day — independent of the search.
    //  **ونطاقُ الرقم نطاقُ القائمة تحته** (§4.ar البند ١١): كان الرقمُ لفرع التسجيل وحده، والقائمةُ تُظهر
    //  معه المُتاحَ للفرع (ترحيل ٠٨٠) — فلا يطابق الرقمُ ما تحته.
    const badgeConds: any[] = [activePatientDrizzle()];
    if (!isAdmin) badgeConds.push(patientVisibleToScopeSql([branchSession?.branchId ?? -1]));
    else if (req.query.branchId && req.query.branchId !== "all") {
      const b = parseInt(String(req.query.branchId));
      if (Number.isFinite(b)) badgeConds.push(patientVisibleToScopeSql([b])); //  بنطاق القائمة نفسِه (§4.gr التكملة)
    }
    const badgeWhere = badgeConds.length ? and(...badgeConds) : sql`TRUE`;
    const [[{ count: branchCount }], dateCountRow] = await Promise.all([
      db.select({ count: sql<number>`COUNT(*)::int` }).from(patients).where(badgeWhere),
      visitDate
        ? db.select({ count: sql<number>`COUNT(*)::int` }).from(patients).where(and(
            badgeWhere,
            //  **وعدُّ «حسب التاريخ» بتعريف قائمته** (§4.ar البند ١١): كان زياراتٍ وحدها، والقائمةُ تعدّ
            //  المصادرَ الستّة (تسجيل · زيارة · دفعة · معاينة · طلب جهاز · أمر تصنيع) — فمَن دفع يومَها ولم يزُر
            //  كان في القائمة لا في الرقم.
            patientActiveOnDate(visitDate, activityScope),
          ))
        : Promise.resolve([{ count: 0 }]),
    ]);

    res.json({
      total: Number(count),
      page, pageSize,
      counts: { branch: Number(branchCount), date: Number((dateCountRow as any)[0]?.count ?? 0) },
      rows: rows.map((r) => ({
        ...r,
        //  ══ حذفُ الحقل لا تصفيره (إصلاحٌ 2026-09-02) ═══════════════════
        //  عمودٌ غائبٌ لمن لا يملك `canViewPayments` — لا `0` قد يُقرأ
        //  «هذا المريض لم يدفع شيئاً» وهي كذبةٌ ماليةٌ لا تعبيرٌ عن غياب
        //  الصلاحية. `patients_registry_export.ts` (العميل) يبقى كما هو —
        //  حاسبةٌ نقيّة تُستدعى من الشاشة فقط حين `canViewPayments` صحيح.
        ...(canViewPayments ? { totalPaid: paidByPatient.get(r.id) ?? 0 } : {}),
        //  مالُ الأقسام المختارة (غائبٌ حين يطابق الكامل) — والمدفوعُ بصلاحيته كالكامل.
        ...(scopedMoney.has(r.id) ? { scopedCost: scopedMoney.get(r.id)!.cost } : {}),
        ...(canViewPayments && scopedMoney.has(r.id) ? { scopedPaid: scopedMoney.get(r.id)!.paid } : {}),
        activeDeviceAssignments: assignmentsByPatient.get(r.id) ?? [],
        sharedBranchIds: sharedByPatient.get(r.id) ?? [],
        hasPatientApp: appInstalled.has(r.id),
        ...(req.query.lastVisit === "1" ? {
          lastVisitReason: lastVisitByPatient.get(r.id)?.reason ?? null,
          lastVisitAt: lastVisitByPatient.get(r.id)?.at ?? null,
        } : {}),
      })),
    });
  });

  // "Is this person already on file at another centre?" — asked while the
  // receptionist types the name into the registration form.
  //
  // Why it exists (owner, 2026-08-06): reception only ever sees its OWN branch,
  // so a patient who moves between centres is invisible and a second file gets
  // opened for the same person — كاظم حيال مايع ended up with two, in two
  // branches, with the same amputation. The cure is to say so BEFORE the file
  // is created: reception then asks the manager to TRANSFER him (that endpoint
  // already exists and moves his whole history) instead of starting from zero.
  //
  // This deliberately reaches ACROSS the branch boundary reception normally
  // lives inside, so it returns the bare minimum needed to recognise a person
  // and act — name, phone, branch — and never the clinical or financial record.
  app.get("/api/patients/lookup-by-name", isAuthenticated, async (req, res) => {
    const branchSession = (req.session as any).branchSession;
    //  ══ `canAddPatients` وحدها — لا منحَ دورٍ إضافي (إصلاحٌ 2026-09-01) ══
    //  كانت «مدير الفرع» تفتح البابَ بصرف النظر عن العَلَم المخزَّن على
    //  صفّه. صار العَلَمُ نفسُه — الذي يُقرأ حيّاً على كل طلب — الحَكَمَ
    //  وحده، بلا استثناءٍ من الدور.
    const canAsk = branchSession?.isAdmin
      || Boolean(branchSession?.permissions?.canAddPatients);
    if (!canAsk) return res.status(403).json({ message: "غير مصرح" });

    const name = String(req.query.name ?? "").trim();
    // Two characters find everybody; a real name is the point of the check.
    if (name.length < 3) return res.json({ matches: [] });

    // ══ **والمحذوفُ لا يُقرأ هنا إطلاقاً** (قرارُ مالكٍ صريح، ٢٠٢٦-٠٩-١٨)
    //  ═══════════════════════════════════════════════════════════════════
    //  كان هذا المسارُ يقرأ صفوفَ السلّة ويُخرجها في `inTrash`/`inTrashCount`/
    //  `trashNotice` — تنبيهاً على «ملفٍّ مطابقٍ محذوف» قبل التسجيل. وقد
    //  خرج المحذوفُ من **كلّ** أغراض تسجيل مريضٍ جديد (القسم ٤.ب‌ب في
    //  `CLAUDE.md`)، فلم يعد يُعامَل موجوداً هنا: لا يظهر، ولا يُعَدّ، ولا
    //  يولّد تنبيهاً.
    //
    //  **والتصفيةُ في SQL قبل `LIMIT` لا بعده**: الحدُّ عشرون صفّاً، فصفوفُ
    //  السلّة كانت تزاحم المطابقاتِ الفعّالة عليه ثمّ تُسقَط بعد القراءة —
    //  فقد يُحجَب نظيرٌ **فعّالٌ** في فرعٍ آخر لأن محذوفاً سبقه (نفسُ درسِ
    //  التصفية قبل الحجز في ٤.ج).
    const mine = accessibleBranchesFor(req); // null ⇒ admin sees everything
    const rows = await db
      .select({
        id: patients.id,
        name: patients.name,
        phone: patients.phone,
        patientCode: patients.patientCode,
        branchId: patients.branchId,
        branchName: branches.name,
        createdAt: patients.createdAt,
      })
      .from(patients)
      .leftJoin(branches, eq(branches.id, patients.branchId))
      .where(and(
        sql`${patients.name} ILIKE ${"%" + name + "%"}`,
        activePatientDrizzle(),
      ))
      .limit(20);

    // Only the ones the asker CANNOT already see: a namesake inside their own
    // branch is their own list's business, not a cross-branch warning.
    //  **وهذا الحدُّ لم يتغيّر بحرف** — كشفُ المريض الفعّال عبر الفروع كما كان.
    const matches = mine === null
      ? []
      : rows.filter((r) => !mine.includes(r.branchId));

    res.json({ matches });
  });

  // ══ توفّرُ الاسم عند التسجيل — بادئةٌ لا تشابهٌ ولا مطابقةٌ جزئية ═══════
  //  فحصٌ حيّ أثناء الكتابة يقود الحدَّ الأحمر/الأخضر في نموذج التسجيل.
  //  **قراءةٌ فقط بلا قفل** — للإرشاد وحده؛ البابُ الفعليّ عند الحفظ نفسُه
  //  `POST /api/patients` (`storage.createPatient` عبر
  //  `assertNameAvailableForRegistration`، بقفلٍ استشاريّ حقيقي). فسباقٌ
  //  بين هذا الفحص وضغطةِ الحفظ لا يُنتج تسجيلاً مزدوجاً — أسوأُ ما يقع أن
  //  تخضرّ الحدودُ لحظةً ثم يردّ الحفظُ ٤٠٩ إن سبقه تسجيلٌ آخر بجزءِ ثانية.
  //  **ولا يكشف شيئاً عن المطابقات**: لا اسمَ، لا فرعَ، لا رقمَ، لا عدداً —
  //  `available` (وسببٌ محكوم `reason`/`message` عند الحجب فقط) وهذا كلُّ ما
  //  تحتاجه الواجهة (بخلاف `lookup-by-name` فوقها، التي تُرجع المطابقاتِ
  //  **الفعّالة** عبر الفروع لغرضها الخاصّ).
  //
  //  **والفعّالون وحدهم** (قرارُ مالكٍ صريح، ٢٠٢٦-٠٩-١٨): مطابقةٌ فعّالة
  //  ⟵ `active_conflict` بالرسالة المعتمَدة القديمة بلا تغيير؛ **ومريضٌ
  //  محذوفٌ لا يُقرأ أصلاً** فلا يصير حدّاً أحمرَ في الشاشة — كان يُردّ
  //  `trash_conflict` فيمنع الحفظ، وقد خرج المحذوفُ من منعِ التكرار
  //  كلّياً (`patients/duplicate_guard.ts`، القسم ٣). والحسمُ في
  //  `checkNameAvailability` القانونية، لا نسخةٌ ثانية من منطق البادئة هنا.
  app.get("/api/patients/name-availability", isAuthenticated, async (req, res) => {
    const branchSession = (req.session as any).branchSession;
    const canAsk = branchSession?.isAdmin
      || Boolean(branchSession?.permissions?.canAddPatients);
    if (!canAsk) return res.status(403).json({ message: "غير مصرح" });

    const name = String(req.query.name ?? "");
    const result = await checkNameAvailability(db, name);
    res.json(result);
  });

  app.get(api.patients.get.path, isAuthenticated, async (req, res) => {
    const id = Number(req.params.id);
    const patient = await storage.getPatient(id);
    const ctx = getUserContext(req);

    //  ══ **الإتاحةُ لفروعٍ إضافية تُقرأ هنا أيضاً** (ترحيل ٠٨٠ — إصلاحٌ
    //  2026-09-16) ═══════════════════════════════════════════════════════
    //  كان الشرطُ `patient?.branchId === ctx.branchId` — **فرعُ التسجيل
    //  وحده**، وهو بعينه النمطُ الذي يمنعه `patients/branch_access.ts`
    //  صراحةً. فسجلُّ المرضى (`/api/patients/registry`) يُظهر للفرع المُتاح
    //  له الصفَّ بـ`patientVisibleToScopeSql`، ثمّ تُردّ هذه النقطةُ ٤٠٤ على
    //  الضغطة: يرى الموظّفُ المريضَ ولا يفتح ملفَّه.
    //
    //  والنطاقُ يُبنى بالشكل نفسِه الذي كان يفتح البابَ قبل اليوم، فلا
    //  صلاحيةَ تتّسع ولا تضيق: **مسؤولٌ عامّ** أو **موظّفٌ بلا فرعٍ بعد**
    //  ⟶ `null` (تُرجع `scopeReachesPatient` له `true` كما كان)، وإلّا
    //  فرعُ جلسته وحده — و`scopeReachesPatient` تقيس بفرع التسجيل **أو**
    //  إتاحةٍ صريحة، وهي القاعدةُ التي يستعملها السجلّ حرفاً بحرف.
    const viewScope: number[] | null =
      ctx.role === 'admin' || !ctx.branchId ? null : [Number(ctx.branchId)];
    const canAccess = patient ? await scopeReachesPatient(viewScope, patient) : false;

    if (!patient || !canAccess) {
      return res.status(404).json({ message: "Patient not found or unauthorized" });
    }

    //  ══ `canViewPatients` — لم تكن هذه النقطة تتحقّق من أيّ عَلَمٍ إطلاقاً
    //  (إصلاحٌ 2026-09-02): تثبيتُ الفرع فقط. صار العَلَمُ (يُقرأ حيّاً على
    //  كل طلب) شرطاً لازماً هنا، بلا استثناءٍ من الدور.
    const branchSessionForView = (req.session as any)?.branchSession;
    const canViewThisPatient = ctx.isAdmin || Boolean(branchSessionForView?.permissions?.canViewPatients);
    if (!canViewThisPatient) return res.status(403).json({ message: "ليس لديك صلاحية عرض المرضى" });

    const [payments, documents, visits, ownCases] = await Promise.all([
      storage.getPaymentsByPatientId(id),
      storage.getDocumentsByPatientId(id),
      storage.getVisitsByPatientId(id),
      storage.getCasesByPatientId(id),
    ]);
    //  ══ **«بلا قسم»** (§4.hh): دفعةٌ لا تعدّها أيُّ بطاقة (بلا قسم، أو على قسم مريضٍ آخر) — تُوسَم صفّاً صفّاً ويُقال مجموعُها،
    //  فلا تظهر في سجلّ قسمٍ لا تعدّها بطاقتُه، ويرى الملفُّ تحذيراً قرب البطاقات. قاعدةٌ واحدة (`shared/payment_case.ts`).
    const ownCaseIds = ownCases.map((c) => c.id);
    const unattributed = unattributedTotals(payments, ownCaseIds);
    //  **«بانتظار اعتماد المسؤول»** (§4.hh): الطلبُ المعلَّق على كلّ دفعة — يصل مع الدفعات وحدها (المحجوبةِ عمّن لا يرى المال أدناه).
    const pendingCorrections = payments.length ? await pendingCorrectionsForPatient(id) : new Map();

    //  ══ وصفٌ أغنى لدفعات الأجهزة — بلا مسّ `payment.notes` المخزَّن
    //  (المرحلة السابعة) ══════════════════════════════════════════════════
    //  عرضٌ مُشتقٌّ فقط: `displayDescription` حقلٌ إضافيّ، والنصُّ الخام يبقى
    //  كما هو للتعديل والتدقيق. راجع `shared/payment_description.ts`.
    const linkedEpisodeIds = Array.from(new Set(
      payments.map((p) => p.deviceEpisodeId).filter((v): v is number => v !== null),
    ));
    const episodeFields = await getEpisodeDisplayFieldsByIds(linkedEpisodeIds);
    //  ══ **العدُّ يقتصر على دفعات البيع — لا كلّ ما يشير إلى الحلقة** ══════
    //  دفعةُ صيانةٍ (`visitId` غيرُ فارغ) قد تشير إلى الحلقة نفسِها التي
    //  بِيعت جزءاً — الحالةُ التي يمنعها حارسُ `visitId` في `deriveDevice
    //  PaymentDisplay` نفسِه (لا اشتقاقَ «بيع» عليها إطلاقاً). فلو دخلت في
    //  هذا العدّ لخفّضت دفعةَ الشراء الوحيدة زوراً إلى «أكثرَ من دفعة»،
    //  فتفقد «مدفوع بالكامل/من-المتبقي» رغم أنها الدفعةُ الوحيدة فعلاً على
    //  ذلك السعر — والصيانةُ لا تُغيّر `agreed_cost` بحرف.
    const paymentCountByEpisode = new Map<number, number>();
    for (const p of payments) {
      if (p.deviceEpisodeId !== null && p.visitId === null) {
        paymentCountByEpisode.set(
          p.deviceEpisodeId, (paymentCountByEpisode.get(p.deviceEpisodeId) ?? 0) + 1,
        );
      }
    }
    const paymentsWithDisplay = payments.map((p) => {
      const ep = p.deviceEpisodeId !== null ? episodeFields.get(p.deviceEpisodeId) ?? null : null;
      return {
        ...p,
        displayDescription: p.deviceEpisodeId !== null
          ? deriveDevicePaymentDisplay(p, ep, {
              linkedPaymentsCount: paymentCountByEpisode.get(p.deviceEpisodeId) ?? 0,
            })
          : null,
        //  ══ **لأيّ جهازٍ هذه الدفعة** (٢٠٢٦-٠٩-٢٣) ══════════════════════
        //  مريضٌ بجهازين كان يرى في جدول الدفعات صفوفاً لا تدلّ على شيء،
        //  فلا يعرف أيَّ عمليةٍ تخصّ ولا يتبيّن أثرَ نقلِ دفعةٍ بين جهازين.
        //  والحقلان مشتقّان للعرض — لا عمودَ جديد ولا حسابَ يتغيّر.
        //  **ولا يصلان إلّا مع الدفعات نفسِها**، وتلك محجوبةٌ عمّن لا يملك
        //  `canViewPayments` (الفحصُ أدناه)، فلا يفتحان باباً جديداً.
        deviceSequence: ep ? ep.sequenceNumber : null,
        deviceRequestedItem: ep ? ep.requestedItem : null,
        unattributed: isUnattributedPayment(p, ownCaseIds),
        pendingCorrection: pendingCorrections.get(p.id) ?? null,
      };
    });

    //  ══ `canViewPayments` — دفعاتُ الملفّ لا تصل لمن لا يملك عرضَها
    //  (إصلاحٌ 2026-09-02) ═══════════════════════════════════════════════
    //  حذفُ الحقل لا تصفيره: عمودٌ غائبٌ لا صفرٌ يُقرأ «لم يدفع شيئاً» أو
    //  «متبقّيه كامل الكلفة» — كذبةٌ ماليةٌ لا حالةَ صلاحية. الواجهةُ
    //  (`PatientDetails.tsx`) تُخفي بطاقةَ «الملخّص الماليّ» وتبويبَ
    //  «الدفعات» كاملَين حين يغيب هذا الحقل، بدل حساب متبقٍّ من صفرٍ مزيّف.
    const canViewPaymentsForThisPatient =
      ctx.isAdmin || Boolean(branchSessionForView?.permissions?.canViewPayments);

    //  ══ **وعدّادُ الجلسات يُحسَب في الخادم لمن حُجب عنه المال** ═══════════
    //  (تصحيحُ ٢٠٢٦-٠٩-٢١). الجلسةُ المُهداة تزيد الرصيدَ ولا تزيد المال،
    //  فلا يراها اشتقاقٌ من الكلفة ما لم تُميَّز — **وتمييزُها في الردّ
    //  تسريب**: «كم أُهديت مقابل كم دُفعت» قرارٌ ماليّ على مسارٍ يحجب المال.
    //
    //  فالحسابُ يقع هنا بالدالّة المُختبَرة نفسِها (`resolvePurchasedSessions`
    //  — `test:physio-sessions`)، ويصل العميلَ **مجموعاً بلا تصنيف**: كم
    //  جلسةً لكلّ نوع، وهي حقيقةٌ سريريّةٌ يعرضها بادجُ الرأس وبطاقةُ «ملخّص
    //  الجلسات». والمدخلاتُ نفسُها التي كان العميلُ يمرّرها: الخطةُ المخزَّنة
    //  ونصُّها وكلفةُ حالة العلاج الطبيعي (وإلّا مجموعُ المريض، كما تفعل
    //  الشاشةُ حين لا تكون الحالاتُ قد وصلت بعد).
    let physioSessionsResolved: ReturnType<typeof resolvePurchasedSessions> | undefined;
    if (!canViewPaymentsForThisPatient && patient.isPhysiotherapy) {
      const cases = await storage.getCasesByPatientId(id);
      const physioCase = cases.find((c) => c.caseType === "physiotherapy");
      physioSessionsResolved = resolvePurchasedSessions({
        plan: (patient as any).physioPlan,
        treatmentTypeText: patient.treatmentType,
        caseCost: physioCase?.cost ?? patient.totalCost ?? 0,
        paymentSessions: payments.map((p) => ({
          treatmentType: p.paymentTreatmentType ?? null,
          sessionCount: p.sessionCount ?? null,
          isFree: Boolean(p.isFreeSessions),
          returned: (p as any).returnedSessions ?? null,
        })),
      });
    }

    //  ══ **الرقمُ المشترك** (§4.ef) — مع مَن، ومَن يستعمله أيضاً، وهل يفتح السائلُ ملفَّه.
    const sharing = await loadPhoneSharing(db as any, patient as any);
    const reach = async (x: { id: number; branchId: number | null }) => reachesPatient(req, x);
    const phoneSharedWith = sharing.with ? { ...sharing.with, reachable: await reach(sharing.with) } : null;
    const phoneSharedBy = await Promise.all(sharing.usedBy.map(async (u) => ({ ...u, reachable: await reach(u) })));

    res.json({
      ...patient,
      phoneSharedWith,
      phoneSharedBy,
      ...(canViewPaymentsForThisPatient
        ? { payments: paymentsWithDisplay, unattributedPaid: unattributed.amount, unattributedPaymentsCount: unattributed.count }
        //  ══ ملخّصُ جلساتٍ غيرُ ماليّ — راجع تعليق `summarizePaymentSessions`
        //  أعلاه ═════════════════════════════════════════════════════════
        : { paymentSessionsSummary: summarizePaymentSessions(payments) }),
      ...(physioSessionsResolved ? { physioSessionsResolved } : {}),
      documents,
      visits,
    });
  });

  // Independent cases for a patient (Phase 1 of the per-case architecture).
  // Read-only; each case carries its own details/cost, and case-attributed
  // visits/payments totals so the UI can show a page per specialty.
  app.get("/api/patients/:id/cases", isAuthenticated, async (req, res) => {
    const id = Number(req.params.id);
    const patient = await storage.getPatient(id);
    const branchSession = (req.session as any).branchSession;
    // Per-case financials (cost/paid/remaining): a PURE prosthetics expert is
    // financially locked out (same rule as the manufacturing module), and
    // everyone else needs view rights + the patient inside their branches.
    if (onlyRoles(branchSession, ["prosthetics_expert"])) { // حصر: خبيرٌ لا دورَ له غيره (§4.ch)
      return res.status(403).json({ message: "غير مصرح" });
    }
    //  `canViewPatients` وحدها — لا منحَ دورٍ إضافي (إصلاحٌ 2026-09-01).
    const canView = branchSession?.isAdmin || Boolean(branchSession?.permissions?.canViewPatients);
    if (!canView) return res.status(403).json({ message: "غير مصرح" });
    const allowedCases = accessibleBranchesFor(req);
    const canAccess = await reachesPatient(req, patient);
    if (!patient || !canAccess) return res.status(404).json({ message: "Patient not found or unauthorized" });

    const [cases, payments, visits, notBought] = await Promise.all([
      storage.getCasesByPatientId(id),
      storage.getPaymentsByPatientId(id),
      storage.getVisitsByPatientId(id),
      //  «لم يشترِ» وسببُه على بطاقة القسم (§4.bm) — ليس مالاً، فيصل الطبيبَ ومَن لا يرى الدفعات أيضاً.
      caseNotBoughtByCase(id),
    ]);
    // A PURE doctor is financially locked out like the expert is — but unlike
    // the expert they DO work in the patient page, and the case rows are what
    // tell them which specialties this patient is being treated for. So the
    // cases are returned with the money stripped out at the source, rather than
    // 403'ing the endpoint (which would blank their clinical view) or trusting
    // the UI to hide fields the payload still carries.
    const financiallyBlind = onlyRoles(branchSession, ["doctor"]); // حصر: طبيبٌ لا دورَ له غيره (§4.ch)
    //  ══ `canViewPayments` — لا `paid`/`remaining` لمن لا يملكها (إصلاحٌ
    //  2026-09-03) ═══════════════════════════════════════════════════════
    //  قاعدةٌ مستقلّة عن حجب الطبيب أعلاه: الكلفةُ (`cost`) ليست دفعةً فتبقى
    //  ظاهرة لمستخدمٍ عاديٍّ لا يملك `canViewPayments` — لكنّ المُشتقَّ من
    //  الدفعات الفعلية (`paid`/`remaining`) يُحذَف من الردّ لا يُصفَّر.
    //  وحارسُ الطبيب أصرم (يحجب الكلفةَ نفسَها) ويبقى حرفاً بحرف: حين
    //  يتحقّق الشرطان معاً يسود `financiallyBlind`.
    const canViewPayments = branchSession?.isAdmin || Boolean(branchSession?.permissions?.canViewPayments);

    //  ══ **مواصفاتُ كلّ جهازٍ على حدة** (المالك ٢٠٢٦-١٠-٠٥) — حين للخيط جهازان مَبيعان فأكثر: `details` صفٌّ واحد يحمل
    //  آخرَ بيع، فتُرفَق الأجهزةُ بمواصفات معاينة كلٍّ منها وتعرضها البطاقةُ بدلَه. وجهازٌ واحد يبقى كما كان (لقطتُه هي معاينتُه).
    const devicesByCase = await caseDeviceSpecs(cases.map((c) => c.id));
    //  ══ **قلمُ الكلفة على حالةٍ مُباعة هو «تصحيح سعر البيع»** (§4.gh — قرارُ المالك ٢٠٢٦-١١-١٠) ══
    //  لكلّ حالةٍ بيوعُها التي يُصحَّح سعرُها، ولكلٍّ منها: أيصحّحه هذا المستخدم (`mayCorrect` — قاعدةُ زرّ البطاقة نفسُها:
    //  مسؤولٌ أو مديرُ فرع، ومن فرعٍ يصله). فالشاشةُ تفتح من القلم النافذةَ نفسَها، والخادمُ يردّ القلمَ الحرّ عليها.
    const correctables = financiallyBlind ? [] : await followupStore.salePriceCorrectablesForPatient(id);
    const scopeForCorrection = accessibleBranchesFor(req);
    const mayCorrectAny = canCorrectSalePrice(branchSession);
    const saleCorrectionsByCase = new Map<number, any[]>();
    const driftForCase = new Map<number, Awaited<ReturnType<typeof followupStore.saleCostDriftForCase>>>();
    for (const x of correctables) {
      if (mayCorrectAny && !driftForCase.has(x.caseId)) {
        driftForCase.set(x.caseId, await followupStore.saleCostDriftForCase(db, x.caseId));
      }
      const list = saleCorrectionsByCase.get(x.caseId) ?? [];
      list.push({
        followupId: x.followupId, deviceEpisodeId: x.deviceEpisodeId, sequenceNumber: x.sequenceNumber,
        approvedPrice: x.approvedPrice, originalPrice: x.originalPrice,
        label: requestedItemLabel(x.requestedItem),
        mayCorrect: mayCorrectAny && (scopeForCorrection === null || scopeForCorrection.includes(x.branchId)),
        //  ما انحرف به القسمُ بعد البيع (§4.gh) — لمن يصحّح وحده، فتقوله النافذةُ من أوّل فتحها.
        costDrift: driftForCase.get(x.caseId) ?? null,
      });
      saleCorrectionsByCase.set(x.caseId, list);
    }
    //  ══ **«بانتظار اعتماد المسؤول» على تكلفة القسم** (§4.hh التكملة ٣) — طلبُ التعديل المعلَّق لكلّ قسم، لمن يرى الكلفة (لا الطبيب المحجوب عنها).
    const pendingCost = financiallyBlind ? new Map() : await pendingCaseCostRequestsForPatient(id);
    //  ══ **جهازٌ ينتظر قرار البيع** — ملاحظةُ المالك ٢٠٢٦-١٢-٠٣ (أزرارٌ لا تناسب حالةَ المريض): الشرطُ نفسُه الذي يردّ به
    //  `caseCostEditBlockTx` القلمَ بـ٤٠٩ (`hasActiveFollowup` بنوع القسم) — فالشاشةُ لا تعرض قلماً يرفضه الخادمُ دائماً.
    const pendingSaleTypes = new Set<string>();
    if (!financiallyBlind) {
      for (const t of ["prosthetic", "medical_support"] as const) {
        if (cases.some((c: any) => c.caseType === t)
          && await followupStore.hasActiveFollowup({ patientId: id, serviceType: t })) pendingSaleTypes.add(t);
      }
    }
    // Attach per-case paid total + visit count (case-attributed rows).
    const enriched = cases.map((c0000) => {
      const pc = pendingCost.get(c0000.id);
      const c000 = pc ? { ...c0000, pendingCostRequest: pc } : c0000;
      const sc = saleCorrectionsByCase.get(c000.id);
      const c00 = sc ? { ...c000, saleCorrections: sc } : c000;
      const devs = devicesByCase.get(c00.id);
      const c0 = devs && devs.length >= 2 ? { ...c00, devices: devs } : c00;
      const nb = notBought.get(c0.id);
      const c1 = nb ? { ...c0, notBought: nb } : c0;
      const c = pendingSaleTypes.has((c1 as any).caseType) ? { ...c1, pendingSale: true } : c1;
      const caseVisits = visits.filter((v: any) => v.caseId === c.id);
      if (financiallyBlind) {
        const { cost, costSource, ...clinical } = c as any;
        return { ...clinical, visitCount: caseVisits.length };
      }
      if (!canViewPayments) {
        //  مراجعةُ Codex على #816 — **علامةٌ بلا مبلغ** (`hasBalance`) لمن يسجّل الدفعات ولا يرى المدفوعات: نافذةُ الدفعة تسأل بها عن قسم الجهاز الذي عليه دين
        //  (`owesOn`) — بلا `paid` ولا `remaining`.
        const owed = (c.cost || 0) - payments.filter((p: any) => paymentCountsOnCase(p, c.id)).reduce((s: number, p: any) => s + (p.amount || 0), 0);
        return { ...c, visitCount: caseVisits.length, hasBalance: owed > 0 };
      }
      //  **قاعدةُ البطاقة** (`paymentCountsOnCase` — §4.hh): ما يشير إليه `case_id` وحده؛ و«بلا قسم» خارجَ كلّ بطاقة يقوله `unattributedPaid`.
      const casePayments = payments.filter((p: any) => paymentCountsOnCase(p, c.id));
      const paid = casePayments.reduce((s: number, p: any) => s + (p.amount || 0), 0);
      return {
        ...c,
        paid,
        remaining: (c.cost || 0) - paid,
        visitCount: caseVisits.length,
      };
    });
    res.json(enriched);
  });

  // Update a case's cost (admin / branch manager). Historical per-service costs
  // were never stored separately (only the aggregate total_cost), so this lets
  // staff set each case's real cost.
  //
  // ══ يُحرِّك total_cost بالدلتا ويقيّده (تحكّمُ اتّساق الكلفة، 2026-08-30)
  // ═════════════════════════════════════════════════════════════════════
  // كان هذا البابُ يكتب `patient_cases.cost` وحده — بلا لمسِ الإجماليّ ولا
  // قيدِ دفترٍ، فينحرف عن باب «تعديل مريض» الذي يحرّك الاثنين معاً. الآن
  // `storage.updateCaseCost` تحرّك الإجماليَّ بالدلتا (لا كتابةً فوقه) وتقيّد
  // الفرقَ — البابان يكتبان الرقمَ نفسَه بالطريقة نفسِها.
  app.patch("/api/patients/:id/cases/:caseId", isAuthenticated, async (req, res) => {
    const patientId = Number(req.params.id);
    const caseId = Number(req.params.caseId);
    const branchSession = (req.session as any).branchSession;
    //  **المفتاحُ يحكم لا الدور** (قرارُ المالك ٢٠٢٦-٠٩-٣٠، تدقيقُ لوحة الصلاحيات): «إن كان الزرّ مطفأً
    //  على أيٍّ كان — مدير أو موظّف — فلا يتمكّن؛ وإن كان مفعّلاً فيتمكّن». والمسؤولُ العامّ وحده فوقه.
    //  كلفةُ الحالة تعديلٌ لبيانات المريض ⟵ مفتاحُ «تعديل مرضى».
    //  ══ **وحاملُ «طلب تصحيح المدفوعات وتكلفة الأقسام» يطلب** (§4.hh التكملة ٣ — `caseCostEditMode`): بلا «تعديل مرضى» يكتب الرقمَ كما يكتبه
    //  المسؤول، ويُحفظ طلباً يعتمده المسؤولُ (٢٠٢) بسببٍ إلزاميّ — ولا يُطبَّق شيءٌ قبل الاعتماد. والمسؤولُ و«تعديل مرضى» كما كانا حرفاً.
    const costMode = caseCostEditMode({ ...branchSession, permissions: getPermissions(req) });
    if (!costMode) return res.status(403).json({ message: "ليس لديك صلاحية تعديل بيانات المرضى" });
    if (!Number.isInteger(patientId) || patientId <= 0 || !Number.isInteger(caseId) || caseId <= 0) {
      return res.status(400).json({ message: "معرّف غير صالح" });
    }

    const patient = await storage.getPatient(patientId);
    if (!patient) return res.status(404).json({ message: "المريض غير موجود" });
    if (!(await reachesPatient(req, patient))) return res.status(403).json({ message: "غير مصرح لك بهذا الفرع" });

    //  كما كان (`Number(cost)`)، والنصُّ بأرقامٍ عربية يُقرأ بمعناه (§4.hg).
    const rawCost = req.body?.cost;
    const cost = Number(typeof rawCost === "string" ? toEnglishDigits(rawCost) : rawCost);
    if (!Number.isFinite(cost) || cost < 0) return res.status(400).json({ message: "قيمة غير صالحة" });

    const actor = { userId: branchSession?.userId ?? null, userName: branchSession?.displayName ?? null, role: branchSession?.role ?? null };
    //  رمزُ الحارس (`case_has_sale_price_correction`) يصل الشاشةَ كما كان — وحارسُ «جهازٌ ينتظر قرار البيع» بنصّه وحده.
    const fail = (err: any) => {
      if (err instanceof CorrectionError) {
        return res.status(err.status).json(err.code ? { code: err.code, message: err.message } : { message: err.message });
      }
      console.error("[case-cost] فشلٌ غيرُ متوقَّع في تعديل تكلفة القسم:", err);
      return res.status(500).json({ message: "تعذّر حفظ تكلفة القسم — لم يتغيّر شيء. أعد المحاولة." });
    };

    if (costMode === "request") {
      //  السببُ إلزاميٌّ والتغييرُ فعليّ والطلبُ واحدٌ للقسم والحارسان — كلُّها في `requestCaseCostChange` تحت أقفاله.
      try {
        const out = await requestCaseCostChange({ patientId, caseId, cost, reason: String(req.body?.reason ?? ""), actor });
        return res.status(202).json({ status: "pending", request: out.request });
      } catch (err) {
        return fail(err);
      }
    }

    // ══ لا التفاف على اعتماد السعر (ترحيل ٠٥٣) ═══════════════════════════
    // حالةُ جهازٍ تحت متابعةٍ حيّة سعرُها ما اعتمده الطبيب. ومديرُ الفرع
    // **ليس مستثنى**: هذه النقطة كانت بابَه المباشر إلى الرقم، فلو بقيت
    // مفتوحة لصار طلبُ التعديل واعتمادُه زينةً تُتجاوَز بضغطة.
    //
    // **ولا المسؤولُ العام مستثنى.** أن يملك صلاحية الاعتماد لا يعني أن
    // يتخطّى التاريخ: التعديل من هنا يترك الرقم يقفز بلا «كان كذا فصار
    // كذا» ولا مَن اعتمده. فليعتمد من بابه — الباب مفتوح له، وأثرُه يبقى.
    //
    //  ══ **وحالةٌ فيها بيعٌ يُصحَّح سعرُه: مكانٌ واحد** (§4.gh — قرارُ المالك ٢٠٢٦-١١-١٠: «إن عدّلتُ من الأعلى أو من الأسفل يتعدّل في
    //  كلّ مكان، أو اترك مكاناً واحداً كي لا أتوه») ══
    //  القلمُ الحرّ كان يحرّك الكلفةَ وحدها ويُبقي السعرَ والجهاز — ثمّ يقفل «تصحيح سعر البيع» لأنّ الفرقَ يُطرح مرّتين. فالقلمُ في
    //  الشاشة يفتح نافذةَ التصحيح نفسَها، وهذا البابُ يردّه هنا — **والمسؤولُ ليس مستثنى**.
    //
    //  ══ والحارسان والكتابةُ وسطرُ التدقيق في **الكاتب الواحد** (`applyCaseCostEditTx` — §4.hh التكملة ٣) تحت معاملةٍ واحدة: هو نفسُه الذي يطبّق
    //  به اعتمادُ «طلب تعديل التكلفة»، فلا يختلف ما يفعله القلمُ عمّا يفعله الاعتماد.
    try {
      const result = await db.transaction((tx) => applyCaseCostEditTx(tx as any, {
        patientId, caseId, cost, actor,
        ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
      }));
      if (!result) return res.status(404).json({ message: "الحالة غير موجودة" });
      //  **شكلُ الحالة كما كان** (توافقاً مع أيّ عميلٍ قائم يقرأ حقولها
      //  مباشرةً) **وإجماليٌّ إضافيّ** — لا كسرَ عقدٍ، وشفافيةٌ زائدة.
      res.json({ ...result.case, totalCost: result.totalCost });
    } catch (err) {
      return fail(err);
    }
  });

  // ══ **بابان لا واحد: السقالةُ تُهدَم، والتاريخُ يُغلَق** ═══════════════════
  //  المعاينةُ تقول أيُّهما — بأرقامِ المال من القاعدة لا من الشاشة. وكلاهما
  //  للمسؤول العام حصراً كما كان الحذفُ دائماً.
  const caseRemovalGate = (req: any, res: any): { patientId: number; caseType: any } | null => {
    const branchSession = (req.session as any).branchSession;
    if (!branchSession?.isAdmin) {
      res.status(403).json({ message: "سحب نوع الحالة للمدير العام حصراً" });
      return null;
    }
    const patientId = Number(req.params.id);
    const caseType = String(req.params.caseType);
    if (!Number.isInteger(patientId) || patientId <= 0) {
      res.status(400).json({ message: "معرّف غير صالح" });
      return null;
    }
    if (!["prosthetic", "medical_support", "physiotherapy"].includes(caseType)) {
      res.status(400).json({ message: "نوع غير صالح" });
      return null;
    }
    return { patientId, caseType };
  };

  app.get("/api/patients/:id/case-type/:caseType/removal-preview", isAuthenticated, async (req, res) => {
    //  §4.kk — المشرفُ العام يعاين قسمَ العلاج الطبيعي قبل أن يطلب إغلاقَه أو حذفَه (والتنفيذُ باعتماد المسؤول).
    const asSupervisor = req.params.caseType === "physiotherapy"
      && await supervisorRequestsForPatient((req.session as any).branchSession, Number(req.params.id));
    const gate = asSupervisor ? { patientId: Number(req.params.id), caseType: "physiotherapy" as any } : caseRemovalGate(req, res);
    if (!gate) return;
    try {
      const preview = await db.transaction((tx) =>
        previewCaseRemovalTx(tx as any, { patientId: gate.patientId, caseType: gate.caseType }));
      res.json(preview);
    } catch (err: any) {
      if (err instanceof CaseClosureError) {
        return res.status(err.status).json({ message: err.message });
      }
      res.status(500).json({ message: err?.message || "تعذّر قراءة حالة السحب" });
    }
  });

  //  **الإغلاق** — لحالةٍ لها تاريخ. لا يحذف صفّاً واحداً، ويقيّد ما يُسترجَع
  //  حركةً ماليةً مستقلّة. والتدقيقُ بالمعاملة نفسِها.
  app.post("/api/patients/:id/case-type/:caseType/close", isAuthenticated, async (req, res) => {
    const gate = caseRemovalGate(req, res);
    if (!gate) return;
    const branchSession = (req.session as any).branchSession;
    const patient = await storage.getPatient(gate.patientId);
    if (!patient) return res.status(404).json({ message: "المريض غير موجود" });
    try {
      const outcome = await db.transaction(async (tx) => {
        const o = await closeCaseWithHistoryTx(tx as any, {
          patientId: gate.patientId,
          caseType: gate.caseType,
          request: {
            reason: req.body?.reason,
            refundAmount: req.body?.refundAmount,
            refundReason: req.body?.refundReason,
            retainedReason: req.body?.retainedReason,
          },
          actor: {
            userId: branchSession?.userId ?? null,
            userName: branchSession?.displayName ?? null,
          },
        });
        await logAudit({
          entityType: "patient_case", entityId: o.caseId, action: "update",
          userId: branchSession?.userId ?? null, userName: branchSession?.displayName ?? null,
          branchId: patient.branchId, ipAddress: req.ip ?? null,
          userAgent: req.get("user-agent") ?? null,
          oldValues: { status: "active" },
          newValues: {
            status: "closed", caseType: o.caseType,
            netPaid: o.money.netPaid, refunded: o.money.refundAmount,
            retained: o.money.retainedAmount, refundPaymentId: o.refundPaymentId,
          },
          notes: closureAuditNote(o),
          tx,
        });
        return o;
      });
      res.json({ ok: true, ...outcome });
    } catch (err: any) {
      if (err instanceof CaseClosureError) {
        return res.status(err.status).json({ message: err.message });
      }
      res.status(500).json({ message: err?.message || "تعذّر إغلاق الحالة" });
    }
  });

  // Delete a case type from a patient — STRICTLY the general admin (owner's
  // rule: not even branch managers). Cleans ghost cases too. See
  // storage.deleteCaseType for the full safety model.
  app.delete("/api/patients/:id/case-type/:caseType", isAuthenticated, async (req, res) => {
    const branchSession = (req.session as any).branchSession;
    if (!branchSession?.isAdmin) return res.status(403).json({ message: "حذف نوع الحالة للمدير العام حصراً" });
    const patientId = Number(req.params.id);
    const caseType = String(req.params.caseType);
    if (!["prosthetic", "medical_support", "physiotherapy"].includes(caseType)) {
      return res.status(400).json({ message: "نوع غير صالح" });
    }
    const patient = await storage.getPatient(patientId);
    if (!patient) return res.status(404).json({ message: "المريض غير موجود" });
    const reason = typeof req.body?.reason === "string" ? req.body.reason : null;
    try {
      const r = await storage.deleteCaseType(patientId, caseType as any, {
        userId: branchSession?.userId ?? null,
        userName: branchSession?.displayName ?? null,
        reason,
      });
      //  **ويُسمّى ما أُزيل** — سطرُ التدقيق يقول السقالةَ بأرقامها، فيُقرأ
      //  بعد شهر ما الذي سُحب فعلاً لا «حُذف نوع حالة» عارية.
      const d = r.disposed;
      const removed = [
        d.episodeIds.length ? `طلبات أجهزة غير مستعملة: ${d.episodeIds.map((i) => `#${i}`).join("، ")}` : null,
        d.reviewRequestIds.length ? `طلبات مراجعة مسحوبة: ${d.reviewRequestIds.map((i) => `#${i}`).join("، ")}` : null,
        d.markerVisitIds.length ? `زيارات علامة: ${d.markerVisitIds.length}` : null,
      ].filter(Boolean).join(" — ");
      await logAudit({
        entityType: "patient", entityId: patientId, action: "update",
        userId: branchSession?.userId ?? null, userName: branchSession?.displayName ?? null,
        branchId: patient.branchId, ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        oldValues: { caseType, scaffolding: d },
        notes: `حذف نوع حالة ${caseType} (نُقل ${r.movedRows} صفاً للحالة المتبقية)`
          + (removed ? ` — ${removed}` : "")
          + (reason?.trim() ? ` — السبب: ${reason.trim()}` : ""),
      });
      res.json({ ok: true, ...r });
    } catch (err: any) {
      //  **والحاجزُ يصل الشاشةَ بابَه**: رمزٌ وسببٌ ومخرج — لا جملةٌ مسدودة،
      //  ولا نصُّ Postgres خام كما كان يتسرّب من مفتاح `medical_review_requests`.
      if (err instanceof CaseDisposalBlockedError) {
        return res.status(409).json({
          message: err.blocker.reason,
          code: err.blocker.code,
          remedy: err.blocker.remedy,
        });
      }
      //  ══ **ولا نصَّ Postgres خامّاً على أيّ مسار** ═══════════════════════
      //  القرارُ يُؤخَذ تحت قفل المريض، لكنّ فتحَ طلبِ جهازٍ متزامناً لا يأخذ
      //  ذلك القفل — فقد يُدرَج صفٌّ جديد بين القرار والحذف فيرفع ٢٣٥٠٣.
      //  والمعاملةُ تتراجع كاملةً (لا نصفَ كتابة)، لكنّ الرسالةَ كانت تصل
      //  المستخدمَ بنصّ المفتاح الأجنبيّ. فتُترجَم إلى ما يفعله.
      if (String(err?.code) === "23503") {
        return res.status(409).json({
          message: "تغيّرت حالة الملف أثناء التنفيذ — أُضيف طلبٌ أو سجلٌّ جديد لهذا النوع.",
          code: "changed_during_write",
          remedy: "حدّث الصفحة وأعد المحاولة.",
        });
      }
      res.status(409).json({ message: err?.message || "تعذّر الحذف" });
    }
  });

  app.post(api.patients.create.path, isAuthenticated, async (req, res) => {
    //  ══ تشخيصٌ مؤقّت (٢٠٢٦-٠٩-١٧) — راجع server/diagnostics/request_timing.ts.
    //  **تشخيصٌ فقط**: أسطرُ سجلٍّ منسدلة، بلا منطقٍ تجاريّ يتغيّر ولا مهلةٍ
    //  ولا خطوةٍ تُنقَل إلى الخلفية.
    diagRouteHandlerReached(req);
    try {
      // ══ صدقُ التسجيل (تصحيحٌ معماريّ) ═══════════════════════════════════
      // تسجيلُ مريضٍ جديد **لا يعني كلفةً أبداً** — `CreatePatient.tsx`
      // القائمة ترسل `totalCost: 0` دائماً وتصف العملية «قرارٌ فقط، بلا مال
      // هنا»، والتسعيرُ الحقيقي يقع لاحقاً من مسار الخدمة المخصَّص. كلفةٌ
      // غيرُ صفرية هنا كانت تفتح كاتبَ مالٍ مختفياً (كلفةُ المريض + قيدُ
      // كلفة بمصدر `registration`) بلا أن يمرّ أحدٌ بمسار الخدمة. فتُردّ
      // ٤٠٠ **قبل** أيّ لمسٍ للمريض أو حالته أو واتساب أو تدقيق. والصفرُ
      // الصريح — أو الحقلُ المحذوف — مقبولٌ دائماً، توافقاً مع العميل
      // الحاليّ ومع الملفّات القديمة بلا هذا الحقل إطلاقاً.
      const rawTotalCost = req.body?.totalCost;
      const totalCostProvided = rawTotalCost !== undefined && rawTotalCost !== null && rawTotalCost !== "";
      if (totalCostProvided && Number(rawTotalCost) !== 0) {
        return res.status(400).json({
          message: "تسجيل المريض لا يسجّل كلفة — حدّد السعر لاحقاً من مسار الخدمة المخصص.",
        });
      }

      const branchSession = (req.session as any).branchSession;

      //  ══ `canAddPatients` — لم تكن هذه النقطة تتحقّق من أيّ عَلَمٍ إطلاقاً
      //  (إصلاحٌ 2026-09-02): لا شرطَ هنا غير المصادقة. صار العَلَمُ (يُقرأ
      //  حيّاً على كل طلب) شرطاً لازماً، بلا استثناءٍ من الدور — نفسُ
      //  العَلَم الذي يحرس `new-service`/`price-physio`/`add-case-type`.
      const canCreatePatient = branchSession?.isAdmin || Boolean(branchSession?.permissions?.canAddPatients);
      if (!canCreatePatient) {
        return res.status(403).json({ message: "ليس لديك صلاحية إضافة مرضى" });
      }

      // Determine branchId. Non-admins are ALWAYS pinned to their own branch —
      // they cannot create a patient (or a manufacturing work order) for
      // another branch, even by forging branchId in the request body.
      let branchId = req.body.branchId;
      if (branchSession && !branchSession.isAdmin) {
        branchId = branchSession.branchId;
      }
      if (!branchId || branchId === 0) {
        return res.status(400).json({ message: "يجب اختيار الفرع" });
      }
      //  **ولا مريضَ جديدٌ في فرعٍ مغلقٍ مؤقتاً** (ترحيل ٠٩٤، §4.bw).
      if ((await closedBranchIds()).has(Number(branchId))) {
        return res.status(400).json({ message: `${BRANCH_CLOSED_MESSAGE} — اختر فرعاً آخر` });
      }

      // ══ **لم يعد الاستقبالُ يُسأل «جديد أم قديم؟»** (ترحيل ٠٦٥) ════════
      //  كان السؤالُ إدارياً في ظاهره وسريرياً في باطنه: الجوابُ «قديم»
      //  يعني في التقارير «ملفُّه الورقيّ قديم»، ويعني في `isLegacyPatient`
      //  **إعفاءً من معاينة الطبيب**. فموظّفةُ الاستقبال تُجيب بصدقٍ إداريّ
      //  فيمضي مريضٌ إلى التصنيع بلا أن يراه طبيب — أثرٌ لم تقصده ولم تُخبَر
      //  به. وسؤالان مختلفان لا يُجابان بحقلٍ واحد.
      //
      //  فانفصلا: **الواقعةُ الإدارية** صارت `hadPriorCenterHistory` (مربّعٌ
      //  صريحٌ لا يعفي من شيء)، **والقرارُ السريريّ** صار `servicePath` على
      //  الحلقة يُسأل مرّةً لكلّ عملية.
      //
      //  ══ والعمودُ يبقى، وقيمتُه للجديد `'new'` ══════════════════════════
      //  لا يُحذَف (تقاريرُ الصفوف القائمة تقرؤه)، ولا يُترك فارغاً (تعود
      //  الفئةُ الثالثة بحكم الأمر الواقع). و`'new'` **هي الصدق**: هذا الصفُّ
      //  أُنشئ اليوم. وهي **الآمنة** كذلك — `'past'` كانت ستمنح كلَّ مسجَّلٍ
      //  جديد إعفاءَ المعاينة التاريخيّ.
      //
      //  **ولا يُقبل من العميل** في أيّ اتجاه: قيمةٌ في جسم الطلب تدّعي أن
      //  هذا الملفَّ «قديم» تدّعي معها إعفاءً لم يقرّره أحد. والتصحيحُ
      //  الإداريُّ بابُه «تعديل مريض» كما كان — مخرجُ الإدارة لم يُمَسّ.
      req.body.patientClassification = "new";

      //  ══ **وما يُسأل عنه الاستقبالُ فعلاً** ═════════════════════════════
      //  «سبق أن تعامل أو اشترى من المركز قبل تسجيله في النظام» — واقعةٌ
      //  يعرفها الموظّفُ من المريض نفسِه. **ولا يُشتقّ منها شيء**: لا إعفاءَ
      //  من معاينة، ولا جهازٌ، ولا حلقةٌ، ولا شراءٌ، ولا أمرُ تصنيع.
      //  وتُقرأ صرامةً — أيُّ قيمةٍ غير `true` تعني «لا».
      req.body.hadPriorCenterHistory = req.body?.hadPriorCenterHistory === true;

      //  ══ **استمارةُ المراجع** (ترحيل ١١٤، §4.cq) — للأطراف والمساند، **وللعلاج الطبيعي** (§4.da) ══
      //  تُرسل `intakeSheet: true` ومعها القسمُ و«المطلوب»؛ والقسمُ يقرّر الأعلامَ **هنا** لا في العميل، وحقولُها كلُّها
      //  إلزامية إلّا الملاحظات (`checkIntakeSheet` — القاعدةُ نفسُها التي تفحص بها الشاشة). واستمارةُ العلاج الطبيعي
      //  بلا «المطلوب» ومعها «سبب المراجعة»، وفي فروعه وحدها. وطلبٌ بلا `intakeSheet` (عميلٌ قديم) يمرّ كما كان.
      const intakeSheet = req.body?.intakeSheet === true;
      const intakeDepartment = req.body?.department;
      if (intakeSheet) {
        if (intakeDepartment === "prosthetic") {
          Object.assign(req.body, { medicalCondition: "amputee", isAmputee: true, isMedicalSupport: false, isPhysiotherapy: false, supportType: "" });
        } else if (intakeDepartment === "medical_support") {
          Object.assign(req.body, { medicalCondition: "medical_support", isAmputee: false, isMedicalSupport: true, isPhysiotherapy: false, amputationSite: "" });
        } else if (intakeDepartment === "physiotherapy") {
          //  **استمارةُ العلاج الطبيعي** (§4.da): «التشخيص» للفاحص وحده — لا يُقرأ هنا، و«سبب المراجعة» مكانُه.
          Object.assign(req.body, { medicalCondition: "physiotherapy", isAmputee: false, isMedicalSupport: false, isPhysiotherapy: true,
            amputationSite: "", supportType: "", diseaseType: "" });
        }
      }
      //  **والمحافظةُ من القائمة أو لا شيء**، **وتاريخُ الإصابة تاريخٌ أو حالة — لا الاثنان** (قيدُ الترحيل ١١٤).
      if (req.body?.governorate === "" || req.body?.governorate === undefined) req.body.governorate = null;
      else if (!isGovernorate(req.body.governorate)) {
        return res.status(400).json({ message: "اختر المحافظة من القائمة", missing: ["governorate"] });
      }
      Object.assign(req.body, normalizeInjuryDate(req.body?.injuryDate, req.body?.injuryDateStatus));

      // The amputation/device details are the doctor's decision. Only
      // management and doctors may pre-record them at registration; any other
      // session's values are dropped at the source — the UI hides the builder
      // for reception, and this makes the hiding real rather than cosmetic.
      const mayWriteClinical =
        branchSession?.isAdmin ||
        hasRole(branchSession, "branch_manager") ||
        hasRole(branchSession, "doctor") ||
        Boolean(branchSession?.permissions?.canWriteMedicalExam);
      const creationBody: any = { ...req.body };
      if (!mayWriteClinical) {
        for (const k of [
          // أطراف — `amputationSite` is deliberately ABSENT (owner, 2026-07-31):
          // reception records the amputation itself now, and the doctor's exam
          // opens carrying it. The DEVICE specs below stay the doctor's.
          "prostheticType", "siliconType", "siliconSize",
          "suspensionSystem", "footType", "footSize", "kneeJointType",
          // مساند: `supportType` و `injurySide` عادا للاستقبال أيضاً
          // (قرار المالك 2026-08-06) — المساند تُعامَل كالأطراف تماماً:
          // الاستقبال يسجّل القرار الأولي والطبيب يفتح عليه ويغيّره.
          // علاج طبيعي: `diseaseType` عاد للاستقبال (قرار المالك 2026-08-01) —
          // العلاج الطبيعي لا يشترط معاينة في أي فرع، فالاستقبال يُدخل كل شيء
          // والطبيب زيادة خير. (نقض صريح لقرار 2026-07-28.)
        ]) {
          delete creationBody[k];
        }
      }

      //  ══ **تأكيدُ الرقم المشترك** (§4.ef) — «قريب يستعمل الرقم نفسه» من نافذة الاستقبال؛ وشكلٌ لا يُقبل يُردّ لا يُتجاهل.
      const sharedPhone = parseSharedPhone(req.body?.sharedPhone);
      if (sharedPhone === undefined) {
        return res.status(400).json({ message: "تأكيد الرقم المشترك غير صالح — اختر صاحب الرقم وصلته", field: "sharedPhone" });
      }
      delete creationBody.sharedPhone;

      const input = api.patients.create.input.parse({
        ...creationBody,
        branchId
      });

      if (intakeSheet) {
        const chk = checkIntakeSheet({ ...input, department: intakeDepartment, requestedItem: req.body?.requestedItem, requestedItems: req.body?.requestedItems });
        if (!chk.ok) return res.status(400).json({ message: chk.message, missing: chk.missing });
        //  **والعلاجُ الطبيعيُّ في فروعه وحدها** (قرارُ المالك: «بغداد وذي قار») — من توفّر أجهزته في الفرع.
        if (intakeDepartment === "physiotherapy" && !(await physioOfferingBranchIds()).has(Number(input.branchId))) {
          return res.status(400).json({ message: "العلاج الطبيعي غير متوفّر في هذا الفرع", missing: ["branchId"] });
        }
      }

      // ══ **بياناتٌ لا يُصنَع جهازٌ بدونها** ═════════════════════════════
      //  العمرُ والطولُ والوزن ليست حقولاً إدارية: الطرفُ يُصنَع عليها.
      //  ومريضُ البتر يزيد تعريفَ بترِه **منظَّماً** — نصٌّ حرٌّ لا يُصفّى
      //  ولا يُقرأ في أمر التصنيع.
      //
      //  **والخادمُ هو الحارس**: النموذجُ يُبرزها والخادمُ يردّها، فقيمةٌ
      //  افتراضية في واجهةٍ قديمة لا تُقرأ اختياراً من موظّف.
      const req0 = checkRequiredPatientData({
        age: input.age, height: (input as any).height, weight: (input as any).weight,
        isAmputee: (input as any).isAmputee === true,
        amputationSite: (input as any).amputationSite,
      });
      if (!req0.ok) {
        return res.status(400).json({ message: req0.message, missing: req0.missing });
      }

      // Patients are ALWAYS registered WITHOUT an expert — expert assignment is
      // a separate, later step ("تحديد خبير" from the patients registry), so the
      // add form no longer asks for an expert or a delivery date. Prosthetic /
      // support patients simply carry their flags; the "تحديد خبير" action
      // creates the work order (and the expert commits to the delivery date only
      // when they reach the mold stage).
      // ══ موافقةُ واتساب — **قرارُ الموظّف، مؤرَّخاً ومنسوباً** ═══════════
      //  الرايةُ تأتي من النموذج (افتراضُها مرفوعة)، والختمُ والمُقرِّر
      //  يكتبهما الخادمُ لا العميل: قيمةٌ في جسم الطلب تدّعي أن فلاناً وافق
      //  يومَ كذا ليست موافقة. وحين تُترك مطفأة لا يُكتب ختمٌ ولا اسم —
      //  فالفراغُ يقول «لا موافقةَ مسجَّلة» بصدق.
      const waEnabled = (input as any).whatsappNotificationsEnabled !== false;
      (input as any).whatsappNotificationsEnabled = waEnabled;
      (input as any).whatsappConsentAt = waEnabled ? new Date() : null;
      (input as any).whatsappConsentByUserId = waEnabled ? (branchSession?.userId ?? null) : null;

      diagPhase(req, "before_create_patient");
      const patient = await storage.createPatient(
        input,
        //  الطوران الداخليّان (`before/after_sync_patient_cases`) يصلان من
        //  داخل المخزن بنفس معرّف الارتباط — نفسُ نمط `onPhase` القائم في
        //  `server/ai/knowledge/routes.ts`.
        { onPhase: (phase) => diagPhase(req, phase), sharedPhone },
      );
      diagPhase(req, "after_create_patient");

      // كبسةٌ كي يصل الترحيبُ في ثوانٍ لا في دقيقة. **«أطلق وانسَ» وبعد
      // الحفظ** — فشلُها لا يعني شيئاً، والدورةُ الدورية تلتقط ما بقي،
      // ولا يمكن لها أن تُفشل تسجيلاً وقع وثُبِّت.
      if (patient.whatsappNotificationsEnabled) nudgeDispatcher();

      // Owner's instant ping. Fire-and-forget: a Telegram hiccup must never
      // fail or slow the registration itself.
      void (async () => {
        const branch = await storage.getBranch(patient.branchId);
        const services = [
          patient.isAmputee ? "أطراف صناعية" : null,
          patient.isMedicalSupport ? "مساند طبية" : null,
          patient.isPhysiotherapy ? "علاج طبيعي" : null,
        ].filter(Boolean).join("، ") || "غير محدد";
        await notifyNewPatient({
          name: patient.name,
          branchName: branch?.name ?? `فرع #${patient.branchId}`,
          serviceLabel: services,
          registeredBy: branchSession?.displayName ?? "غير معروف",
        });
        //  تلغرام أُوقف كلُّه (قرارُ المالك ٢٠٢٦-١٢-١٠) — فالسطرُ أعلاه لا يُرسل شيئاً، و«مريض جديد» يصل المسؤولَ
        //  في جرس التطبيق وإشعار الهاتف من الصادر (`new_patient`).
        await notifyNewPatientRegistered({
          patientId: patient.id, branchId: patient.branchId, serviceLabel: services,
          registeredBy: branchSession?.displayName ?? "غير معروف", actorUserId: branchSession?.userId ?? null,
        });
      })().catch((err) => console.error("[new-patient] notify failed:", err));

      diagPhase(req, "before_audit");
      await logAudit({
        entityType: "patient",
        entityId: patient.id,
        action: "create",
        userId: branchSession?.userId ?? null,
        userName: branchSession?.displayName ?? null,
        branchId: patient.branchId,
        ipAddress: req.ip ?? null,
        userAgent: req.get("user-agent") ?? null,
        //  **ومَن وافق على الرقم المشترك ومتى** (§4.ef) — في سطر التسجيل نفسِه.
        ...(patient.phoneSharedWithPatientId ? {
          newValues: { phoneSharedWithPatientId: patient.phoneSharedWithPatientId, phoneSharedRelation: patient.phoneSharedRelation },
          notes: `سُجّل برقمٍ مشترك مع الملفّ #${patient.phoneSharedWithPatientId} (${patient.phoneSharedRelation ?? "قريب"})`,
        } : {}),
      });
      diagPhase(req, "after_audit");

      diagPhase(req, "before_response");
      res.status(201).json(patient);
    } catch (err) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.errors[0].message });
      // ══ منعُ تكرار التسجيل — بالاسم بادئةً وبالهاتف مطابقةً تامّة ══════
      //  رُمي **داخل** معاملة `storage.createPatient` قبل أيّ `INSERT` —
      //  فلا مريضَ أُنشئ ولا جهةَ اتصال ولا ترحيبَ ولا تدقيق (كلُّها بعد
      //  هذا السطر في التدفّق الطبيعي، فلم تُنفَّذ أصلاً). الشرحُ الكامل في
      //  `patients/duplicate_guard.ts`.
      if (err instanceof PatientNameConflictError) {
        return res.status(409).json({ message: err.message, code: "patient_name_conflict" });
      }
      if (err instanceof PatientPhoneConflictError) {
        return res.status(409).json(await phoneConflictBody(req, err));
      }
      // ══ **والمحذوفُ لا يمنع تسجيلاً إطلاقاً** (قرارُ مالكٍ صريح،
      //  ٢٠٢٦-٠٩-١٨) ══════════════════════════════════════════════════════
      //  كانت السلّةُ تحجز الهويّةَ هنا أيضاً فيُردّ ٤٠٩ برسالتها الآمنة.
      //  وقد خرج المحذوفُ من منعِ التكرار كلّياً: لا فحصَ سلّةٍ في
      //  `createPatient` ولا تعارضَ يُرمى منها، فلا صنفَ خطأٍ يُلتقَط هنا.
      //  (الهاتفُ على **التعديل** وحده ما زال يحجز — معالجُه في `PUT`
      //  أدناه بحرفه.) الشرحُ في `patients/duplicate_guard.ts`، القسم ٣.
      console.error("Error creating patient:", err);
      // ══ **فشلُ الكتابة يُقال، لا يُترك معلَّقاً** ═══════════════════════
      //  كان `throw err` داخل معالجٍ غير متزامن يصير رفضاً غير ملتقَط:
      //  الخدمةُ تبقى حيّة (حارسُ `index.ts`) **والطلبُ بلا ردٍّ إطلاقاً** —
      //  فتنتظر موظّفةُ الاستقبال دوّارةً حتى تنتهي مهلةُ المتصفّح، ولا تعرف
      //  أحُفظ المريضُ أم لا. وهذا أسوأُ من خطأٍ صريح.
      //
      //  والمعاملةُ تراجعت كاملةً (صفُّ المريض وجهتُه وترحيبُه معاً)، فلا
      //  حالةَ نصفَ مكتوبة تُخفيها هذه الرسالة — وإعادةُ المحاولة نظيفة.
      diagPhase(req, "before_response");
      return res.status(500).json({ message: "تعذّر تسجيل المريض — لم يُحفظ شيء، أعد المحاولة" });
    }
  });

  // ══ **«نقل المريض» تقاعد — البديلُ إتاحةُ الملفّ لفرعٍ إضافيّ** (ترحيل ٠٨٠)
  //
  //  كان هذا البابُ يعيد كتابة `patients.branch_id` و`visits.branch_id`
  //  و`payments.branch_id` و`patient_cases.branch_id` **كلَّها** إلى الفرع
  //  الجديد. فمريضٌ دفع في كربلاء ثمّ جاء ذي قار كان مالُه يُنزَع من حسابات
  //  كربلاء **بأثرٍ رجعيّ** ويُنسَب إلى فرعٍ لم يقبضه: تقريرُ كربلاء عن أمسٍ
  //  مضى يتغيّر اليوم، والفرقُ لا يفسّره أحد.
  //
  //  **والبابُ يتقاعد ولا يُحذف كاتبُه** (نفسُ مبدأ ٤.i/٤.j): يبقى بفحص
  //  صلاحيته الأصليّ حرفياً ثمّ يردّ ٤٠٩ ويدلّ على البابِ الصحيح — فعميلٌ
  //  قديمٌ مفتوحٌ منذ ما قبل النشر يقرأ سبباً لا صمتاً.
  app.post(api.patients.transfer.path, isAuthenticated, async (req, res) => {
    if (!isAdminOrManager(req)) {
      return res.status(403).json({ message: "فقط المدير يمكنه نقل المرضى" });
    }
    return res.status(409).json({
      message: "«نقل المريض» تقاعد — فرعُ التسجيل وحساباتُه لا تتغيّر."
        + " أتِح الملفَّ للفرع الإضافي بدلاً من ذلك"
        + " (POST /api/patients/:id/branch-access)",
    });
  });

  app.put("/api/patients/:id/created-at", isAuthenticated, async (req, res) => {
    //  **المفتاحُ يحكم لا الدور** (قرارُ المالك ٢٠٢٦-٠٩-٣٠، تدقيقُ لوحة الصلاحيات): «إن كان الزرّ مطفأً
    //  على أيٍّ كان — مدير أو موظّف — فلا يتمكّن؛ وإن كان مفعّلاً فيتمكّن». والمسؤولُ العامّ وحده فوقه.
    const cs = (req.session as any)?.branchSession;
    if (!(cs?.isAdmin || cs?.permissions?.canEditPatients)) {
      return res.status(403).json({ message: "ليس لديك صلاحية تعديل بيانات المرضى" });
    }

    const id = Number(req.params.id);
    const allowed = accessibleBranchesFor(req);
    if (allowed !== null) {
      const patient = await storage.getPatient(id);
      if (!patient) return res.status(404).json({ message: "المريض غير موجود" });
      if (!(await reachesPatient(req, patient))) {
        return res.status(403).json({ message: "لا يمكنك تعديل مريض من فرع آخر" });
      }
    }
    const { createdAt } = req.body;
    if (!createdAt) {
      return res.status(400).json({ message: "التاريخ مطلوب" });
    }

    const [updated] = await db.update(patients)
      .set({ createdAt: new Date(createdAt) })
      .where(eq(patients.id, id))
      .returning();

    if (!updated) {
      return res.status(404).json({ message: "المريض غير موجود" });
    }
    res.json(updated);
  });

  app.put(api.patients.update.path, isAuthenticated, async (req, res) => {
    //  يُبلَّغ في الرد: حقلٌ يُسقَط صامتاً يجعل المستخدم يظنّ أنه عدّل.
    let costLockedByFollowup = false;
    try {
      const id = Number(req.params.id);
      const ctx = getUserContext(req);
      const branchSession = (req.session as any).branchSession;
      const existingPatient = await storage.getPatient(id);

      if (!existingPatient) {
        return res.status(404).json({ message: "Patient not found" });
      }

      //  ══ **الفرعُ المُتاحُ له الملفُّ كفرع التسجيل تماماً** (قرارُ المالك ٢٠٢٦-١٠-٠٣، §4.bt) ══
      //  «الإتاحةُ بدل النقل — بصلاحياتٍ كاملة مثل الفرع الأصلي». كان الشرطُ فرعَ التسجيل وحده، فيفتح موظّفُ
      //  الفرعِ المُتاحِ له «تعديل» ويملأ ثمّ يُردّ ٤٠٣ عند الحفظ. فالنطاقُ نفسُه الذي يفتح الملفَّ (GET أعلاه).
      //  وفرعُ التسجيل نفسُه يبقى تصحيحاً للمسؤول العامّ وحده (أدناه).
      const editScope: number[] | null =
        ctx.role === 'admin' || !ctx.branchId ? null : [Number(ctx.branchId)];
      const canAccess = await scopeReachesPatient(editScope, existingPatient as any);
      if (!canAccess) {
        return res.status(403).json({ message: "غير مصرح لك بتعديل هذا المريض" });
      }

      // ══ `canEditPatients` — كانت غائبةً هنا كلّياً (إصلاحٌ 2026-09-01) ════
      // هذه النقطةُ البابُ الوحيد لتعديل مريضٍ عموماً، وكانت تتحقّق من نطاق
      // الفرع فقط: أيُّ مستخدمٍ في الفرع نفسه يعدّل أيَّ حقلٍ عامّ بصرف
      // النظر عن العَلَم المخزَّن على صفّه — فسحبُ الصلاحية من شاشة
      // المستخدمين كان بلا أثر فعليّ على هذه النقطة تحديداً. صار العَلَمُ
      // (يُقرأ حيّاً على كل طلب) شرطاً لازماً هنا، بعد فحص الفرع مباشرة.
      const canEditThisPatient = branchSession?.isAdmin || Boolean(branchSession?.permissions?.canEditPatients);
      if (!canEditThisPatient) {
        return res.status(403).json({ message: "ليس لديك صلاحية تعديل بيانات المرضى" });
      }

      // COST is management-only (owner's rule): even an accountant with
      // edit-patient rights must not change totalCost — only branch managers
      // and the admin may. Everyone else gets the field silently stripped.
      //  **المفتاحُ يحكم لا الدور** (قرارُ المالك ٢٠٢٦-٠٩-٣٠): مَن وصل هنا يحمل «تعديل مرضى»
      //  أصلاً (الفحصُ أعلاه) — فالكلفةُ معه، لا بدور «مدير فرع».
      //  ══ **والمسؤولُ وحده يغيّر الكلفةَ من هنا** (§4.jh — طلبُ المالك ٢٠٢٦-١٢-٠٧: «أريد اعتماداً قبل أن يُنفَّذ أيُّ تغيير»): غيرُه يطلب
      //  من قلم «التكلفة» في بطاقة القسم ويعتمده المسؤول. فالكلفةُ المرسَلة بلا تغيير تُسقَط، والمختلفةُ يُردّ الطلبُ بها.
      const mayEditCost = Boolean(branchSession?.isAdmin);
      if (!mayEditCost && req.body?.totalCost !== undefined && req.body?.totalCost !== null && req.body?.totalCost !== ""
        && Math.round(Number(toEnglishDigits(String(req.body.totalCost)))) !== Math.round(Number(existingPatient.totalCost ?? 0))) {
        return res.status(403).json({
          code: "cost_requires_approval", field: "totalCost",
          message: "تعديلُ الكلفة يحتاج اعتمادَ المسؤول — عدّلها من قلم «التكلفة» في بطاقة القسم فيُرسَل طلباً إليه.",
        });
      }
      const patch: any = { ...req.body };
      //  ══ **تأكيدُ الرقم المشترك** (§4.ef) — حين يتغيّر الرقمُ إلى رقمٍ يحمله قريبٌ له ملفّ. يُقرأ ويُنزع قبل أن يصل المخزن.
      const sharedPhone = parseSharedPhone(patch.sharedPhone);
      if (sharedPhone === undefined) {
        return res.status(400).json({ message: "تأكيد الرقم المشترك غير صالح — اختر صاحب الرقم وصلته", field: "sharedPhone" });
      }
      delete patch.sharedPhone;
      if (!mayEditCost) delete patch.totalCost;

      //  ══ **فرعُ التسجيل وأعمدةُ الحذف ليست حقولَ تعديل** (المراجعةُ الشاملة ٢٠٢٦-١٠-٠٢، §4.bo) ══
      //  كان `patch` يُحفَظ بأيّ عمودٍ أُرسل: فرعُ التسجيل يتغيّر من هنا وقد أُغلق «نقل المريض» بقرار المالك
      //  («فرعُ التسجيل وحساباتُه لا تتغيّر»)، وأعمدةُ السلّة تُكتب على مريضٍ حيّ. فالفرعُ تصحيحٌ للمسؤول العامّ
      //  وحده (مريضٌ سُجّل في فرعٍ خطأً)، وأعمدةُ الحذف لا يكتبها إلّا بابُ السلّة.
      if (!branchSession?.isAdmin) delete patch.branchId;
      else if (patch.branchId !== undefined && (patch.branchId === null || !Number.isFinite(Number(patch.branchId)))) delete patch.branchId;
      for (const k of ["id", "createdAt", "deletedAt", "deletedByUserId", "deletedByName", "deletedByRole", "deletedReason",
        "deletedTotalCost", "deletedTotalPaid", "deletedRemaining", "deletedPendingJson", "deletedNeededAdmin",
        //  ومفتاحُ بطاقة المريض بابُه نقطتُه وحدها (§4.bv).
        "patientCardEnabled", "patientCardEnabledAt", "patientCardEnabledBy"]) {
        delete patch[k];
      }

      //  ══ **بعد المعاينة يعدّل المسؤولُ ومديرُ الفرع** (قرارُ المالك ٢٠٢٦-١٠-٠٩، §4.db) ══
      //  «كلُّ معلومةٍ يدخلها الاستعلاماتُ يعدّلها بعد الحفظ وقبل المعاينة… وبعد المعاينة صلاحيةُ المسؤول ومدير الفرع فقط». والاتّصالُ
      //  (الهاتفُ والمحافظةُ والعنوان) مفتوحٌ دائماً، وما يكتبه الفاحصُ ليس للاستعلامات في أيّ وقت. **بالقيمة لا بحضور المفتاح**:
      //  النموذجُ يرسل كائنَه كاملاً، فالمقفولُ الذي لم يتغيّر يُسقَط صامتاً، والذي تغيّر يُردّ الطلبُ كلُّه بأسماء خاناته.
      {
        //  ما عاد بأرقامٍ لاتينية ولم يتغيّر معناه لا يُكتب (§4.hg).
        for (const k of dropDigitOnlyChanges(patch, existingPatient as any)) delete (req.body as any)[k];
        const editState = await patientEditStateFor(id, branchSession);
        const lockOut = applyEditLocks(patch, existingPatient as any, lockedPatientFields(editState));
        if (lockOut.changed.length) {
          return res.status(403).json({ message: editLockMessage(lockOut.changed), code: "PATIENT_FIELDS_LOCKED", locked: lockOut.changed });
        }
        for (const k of lockOut.dropped) delete (req.body as any)[k];
      }

      // ══ ولا التفاف من هنا أيضاً (ترحيل ٠٥٣) ═══════════════════════════
      // `total_cost` هو ما يبتلع سعر الجهاز في النهاية، فبابُ «تعديل مريض»
      // كان طريقاً ثانياً إليه. ومريضٌ تحت متابعةٍ حيّة سعرُه معتمَد —
      // فيُسقَط الحقل بدل أن يُردّ الطلب كلّه: التعديل الإداري (الاسم،
      // الهاتف، العنوان) يبقى مفتوحاً كما كان، والمال وحده يُحمى.
      //
      // **ولا استثناءَ للمسؤول** — للسبب نفسه أعلاه: التاريخ لا يُتجاوَز.
      if (patch.totalCost !== undefined) {
        const guarded = await Promise.all(
          (["prosthetic", "medical_support"] as const).map((t) =>
            followupStore.hasActiveFollowup({ patientId: id, serviceType: t })),
        );
        if (guarded.some(Boolean)) {
          delete patch.totalCost;
          costLockedByFollowup = true;
        }
      }

      // ══ **إطفاءُ العَلَم لا يُيتّم حالةً** (CASEDEL-06 = INT-15) ═════════
      //  الأعلامُ و`patient_cases` مصدرا حقيقةٍ بلا مزامنة: `syncPatientCases`
      //  **إنشاءٌ فقط** ولا تحذف. فإطفاءُ «أطراف» أو «مساند» من «تعديل مريض»
      //  كان يترك صفَّ الحالة `active` شبحاً — يقرؤه الموزّعُ والطوابيرُ
      //  والمحاسبةُ بينما الملفُّ يقول إن المريض ليس منه.
      //
      //  **والبابُ واحد**: سحبُ الحالة من سلّة بطاقتها — بقاعدة السقالة،
      //  بسببٍ مكتوب، وبسطرِ تدقيقٍ يقول ما أُزيل. فهنا لا يُحذَف شيءٌ ضمناً
      //  ولا يُطفَأ عَلَمٌ يترك شبحاً: يُسقَط الحقلُ ويُبلَّغ الطريق.
      //
      //  والانتقالُ `true ⟶ false` وحده يُمسَك — الرفعُ حرٌّ كما كان،
      //  و«تعديل مريض» يرسل الكائنَ كاملاً في كلّ حفظ فلا يُقاس الحضور.
      //  ══ **ولا يُرفَع عَلَمُ قسمٍ جديد من هنا** (§4.ar البند ٢) ════════════
      //  الرفعُ كان «حرّاً»: يكتب العَلَم وحده — بلا صفّ حالة، ولا علامةِ «إضافة نوع حالة»، ولا طلبِ
      //  معاينةٍ عند الطبيب. ثمّ «إضافة نوع حالة» تردّ ٤٠٩ «مفعّل أصلاً» (تقرأ العَلَم)، وفتحُ طلب الجهاز
      //  يردّ «أضف نوع الحالة أولاً» — فيعلق المريضُ بين بابين (واقعةُ زين العابدين). فالقسمُ الجديد
      //  بابُه واحد، ويُردّ هنا صراحةً بدل أن يُكتب نصفُه.
      for (const [field, label] of [
        ["isAmputee", "أطراف صناعية"],
        ["isMedicalSupport", "مساند طبية"],
        ["isPhysiotherapy", "علاج طبيعي"],
      ] as const) {
        if (patch[field] === true && (existingPatient as any)[field] !== true) {
          return res.status(409).json({
            message: `لإضافة قسم «${label}» للمريض استعمل زرّ «إضافة نوع حالة» في صفحته — فيُنشأ القسمُ ويصل الطبيب. تعديلُ الملفّ لا يضيف قسماً.`,
            code: "ADD_TYPE_VIA_DOOR",
          });
        }
      }

      const orphanedFlags: string[] = [];
      for (const [field, caseType, label] of [
        ["isAmputee", "prosthetic", "أطراف صناعية"],
        ["isMedicalSupport", "medical_support", "مساند طبية"],
        ["isPhysiotherapy", "physiotherapy", "علاج طبيعي"],
      ] as const) {
        if (patch[field] !== false) continue;
        if ((existingPatient as any)[field] !== true) continue;
        const live = await db.execute(sql`
          SELECT 1 FROM patient_cases
           WHERE patient_id = ${id} AND case_type = ${caseType} LIMIT 1
        `);
        if ((live.rows ?? []).length === 0) continue;
        delete patch[field];
        //  **ويُسقَط من `req.body` أيضاً** — لا من `patch` وحده: حارسُ
        //  «التصحيحُ الإداريّ المحض» أدناه يقيس **الوارد** لا المصفّى، فحقلٌ
        //  أُسقط هنا ولم يُسقَط هناك كان يجعل تصحيحَ هاتفٍ يُقاس على أنه
        //  تغييرُ تصنيف، فيُردّ ٤٠٠ «بيانات ناقصة» بدل الملاحظة.
        delete (req.body as any)[field];
        orphanedFlags.push(label);
      }

      // ══ الهوية العلنية ثابتة — ورفضٌ صريح ═══════════════════════════
      // نقلُ رمزٍ بين ملفّين يقلب هويّتين معاً: ورقةٌ بيد مريضٍ تدلّ على
      // غيره، ورسالةُ تلغرام تصل غير صاحبها. فالمحاولة تُردّ برسالتها بدل
      // أن تُبتلع صامتة. ومَن يعيد إرسال الصفّ كما قرأه لا يُعطَّل عليه
      // التعديل — الرفض للتغيير لا لوجود الحقل.
      // (وطبقةُ `storage.updatePatient` ترمي أيضاً، فالمنادي الذي لا يمرّ
      //  بهذه النقطة لا يفلت.)
      if (patch.patientCode !== undefined
        && String(patch.patientCode) !== existingPatient.patientCode) {
        return res.status(400).json({
          message: "رمز المريض ثابت ولا يقبل التعديل", field: "patientCode",
        });
      }
      delete patch.patientCode;

      // Contact number rules on EDIT (deliberately gentler than on create — a
      // legacy patient may have no phone at all and must stay editable):
      //   • a number that is present must be valid;
      //   • an existing number may be REPLACED but never emptied, so a bad
      //     legacy value ("هاتف الجار") gets corrected rather than erased —
      //     the evidence of what was recorded stays until a real number
      //     replaces it.
      if (patch.phone !== undefined) {
        const typed = String(patch.phone ?? "").trim();
        const existingPhone = String(existingPatient.phone ?? "").trim();
        if (!typed) {
          if (existingPhone) {
            return res.status(400).json({
              message: "لا يمكن حذف رقم الاتصال المسجَّل — استبدله برقم صحيح",
              field: "phone",
            });
          }
        } else {
          const n = normalizePhone(typed, patch.phoneCountry || existingPatient.phoneCountry || undefined);
          if (!n.ok) {
            return res.status(400).json({ message: n.reason ?? "رقم اتصال غير صالح", field: "phone" });
          }
        }
      }

      // ══ تبديلُ رايةِ واتساب — والختمُ يكتبه الخادم ════════════════════
      //  رفعُها يسجّل مَن رفعها ومتى. وإطفاؤها **لا يمحو الختمَ القديم**:
      //  «وافق يومَ كذا ثم أوقفنا الإرسال» تاريخٌ صحيح، ومحوُه يجعل الملفَّ
      //  يقول إن أحداً لم يوافق قطّ. وسحبُ الجهة يتكفّل به `updatePatient`.
      if (patch.whatsappNotificationsEnabled !== undefined) {
        const on = patch.whatsappNotificationsEnabled === true;
        patch.whatsappNotificationsEnabled = on;
        if (on && !existingPatient.whatsappNotificationsEnabled) {
          patch.whatsappConsentAt = new Date();
          patch.whatsappConsentByUserId = branchSession?.userId ?? null;
        } else {
          delete patch.whatsappConsentAt;
          delete patch.whatsappConsentByUserId;
        }
      } else {
        //  ولا يكتبهما عميلٌ مباشرةً بحال.
        delete patch.whatsappConsentAt;
        delete patch.whatsappConsentByUserId;
      }

      // ══ **تاريخُ المريض السابق — لا يُكتب إلّا بجوابٍ صريح** (ترحيل ٠٦٥) ══
      //  العمودُ ثلاثيّ: `NULL` = لم يُسأل · `TRUE`/`FALSE` = جوابٌ أعطاه
      //  الموظّف. و«تعديل مريض» يعيد إرسال **كلّ** حقوله في كلّ حفظ، فمربّعٌ
      //  منعكسٌ من صفٍّ فارغ كان سيكتب `FALSE` على ملفٍّ قديم عند تصحيح
      //  هاتفه — أي «نعلم أنه لم يتعامل معنا»، وهو كذبٌ لم يقله أحد.
      //
      //  فالقاعدةُ: **البولياناتُ الصريحة وحدها تُكتب**. وما ليس بولياناً
      //  (بما فيه `null` الذي ترسله الشاشةُ للصفّ غير المسؤول عنه) يُسقَط
      //  فيبقى الفراغُ فراغاً. والشاشةُ تُرسل بولياناً **فقط إن لمس الموظّفُ
      //  المربّع** — فالحارسان يقولان الشيءَ نفسه من طرفين.
      if (patch.hadPriorCenterHistory !== undefined
        && typeof patch.hadPriorCenterHistory !== "boolean") {
        delete patch.hadPriorCenterHistory;
      }

      //  ══ المحافظةُ وتاريخُ الإصابة (ترحيل ١١٤، §4.cq) ══ المحافظةُ من القائمة أو فراغ. **وما اختاره الموظّفُ الآن يغلب**:
      //  تاريخٌ يُكتب يُسقط «منذ الولادة / غير معروف»، وحالةٌ تُختار تُسقط التاريخ — فالقيدُ في القاعدة لا يُكسَر بتعديل.
      if (patch.governorate !== undefined) {
        if (patch.governorate === null || patch.governorate === "") patch.governorate = null;
        else if (!isGovernorate(patch.governorate)) {
          return res.status(400).json({ message: "اختر المحافظة من القائمة", field: "governorate" });
        }
      }
      if (patch.injuryDate !== undefined || patch.injuryDateStatus !== undefined) {
        Object.assign(patch, mergeInjuryDate(
          patch.injuryDate, patch.injuryDateStatus, (existingPatient as any).injuryDate, (existingPatient as any).injuryDateStatus,
        ));
      }

      // ══ تصنيفُ المريض على التعديل — نفسُ منطق رقم الاتصال أعلاه ═══════
      //  الإنشاءُ يُلزم بأحد الاثنين. والتعديلُ يحرس ما بُني:
      //
      //  • **قيمةٌ صحيحة تُقبل دائماً** — «جديد ⇄ قديم» تصحيحٌ مشروع،
      //    ولملفٍّ قديمٍ فارغ هي الطريقُ الوحيد ليُصنَّف أخيراً.
      //  • **وقيمةٌ مخترَعة تُردّ** — ولو كانت غير فارغة: «غير محدَّد» وصفُ
      //    فراغٍ لا خيارٌ ثالث، وقبولُها يجعلها فئةً بحكم الأمر الواقع.
      //  • **ولا يُمحى تصنيفٌ قائم** — كما لا يُمحى رقمُ اتصالٍ مسجَّل.
      //  • **والملفُّ القديم الفارغ لا يُجبَر**: النموذج الكامل يعيد إرسال
      //    الحقل فارغاً، فلو رددنا الطلب لتعذّر تعديلُ هاتفٍ أو عنوان على
      //    آلاف الملفات القديمة. يُسقَط الحقل ويبقى الفراغ فراغاً — لا
      //    يُخمَّن ولا يمنع عملاً لا علاقة له به.
      if (patch.patientClassification !== undefined) {
        const typedClass = String(patch.patientClassification ?? "").trim();
        const hadValidClass = isPatientClassification(existingPatient.patientClassification);
        if (!typedClass) {
          if (hadValidClass) {
            return res.status(400).json({
              message: "لا يمكن إزالة تصنيف المريض — اختر «جديد» أو «قديم»",
              field: "patientClassification",
            });
          }
          delete patch.patientClassification;
        } else if (!isPatientClassification(typedClass)) {
          return res.status(400).json({
            message: "تصنيف المريض يجب أن يكون «جديد» أو «قديم»",
            field: "patientClassification",
          });
        } else {
          patch.patientClassification = typedClass;
        }
      }

      // ══ **والتحريرُ يُكمِل ما يلمسه — لا ما لا يلمسه** ═════════════════
      //  الملفّاتُ القديمة تُقرأ كما هي: لا تعبئةَ ولا تخمين. ومَن يلمس
      //  المقاساتِ أو تعريفَ البتر **يكملها قبل الحفظ** — فلا يُحفَظ نصفُ
      //  الحالة ويُترك الباقي لتعديلٍ لاحق لا يقع.
      //
      //  **لكنّ التصحيحَ الإداريَّ المحض لا يُمنَع**: هاتفٌ خاطئ، أو تصنيف،
      //  أو عنوان. إجبارُ الموظّف على وزنٍ لا يملكه لحظتَها كي يصحّح رقم
      //  هاتفٍ يوقف عملاً مشروعاً بلا مقابل — ونتيجتُه المعتادة أن يُخترَع
      //  رقم، وهو أسوأ من الفراغ لأنه يُقرأ قياساً.
      //
      //  واللحظةُ التي **يجب** أن يكتمل فيها الملفّ هي دخولُه دورةَ تصنيعٍ
      //  جديدة — يحرسها `POST /api/patients/:id/device-episodes`.
      //
      //  **و«لمسَها» تعني أن قيمتَها تغيّرت** لا أن مفتاحَها حضر: نموذجُ
      //  «تعديل مريض» يرسل الكائنَ كاملاً في كل حفظ، فقراءةُ وجود المفاتيح
      //  كانت تردّ كلَّ تصحيحٍ إداريّ على كل ملفٍّ قديم — أي القاعدةَ التي
      //  وُضعت لإلغائها بعينها. فتُقارَن القيمُ بالمخزَّن.
      //
      //  والفحصُ على **الصورة بعد الدمج**: التعديلُ الجزئي يرسل ما تغيّر
      //  وحده، فقياسُ الوارد وحده كان سيردّ تعديلَ هاتفٍ على ملفٍّ مكتمل.
      {
        const before = await storage.getPatient(id);
        if (!isAdministrativeOnlyPatch(req.body, before as any)) {
          const merged = {
            age: patch.age ?? before?.age,
            height: (patch as any).height ?? (before as any)?.height,
            weight: (patch as any).weight ?? (before as any)?.weight,
            isAmputee: (patch as any).isAmputee ?? before?.isAmputee,
            amputationSite: (patch as any).amputationSite ?? before?.amputationSite,
          };
          const req1 = checkRequiredPatientData(merged);
          if (!req1.ok) {
            return res.status(400).json({ message: req1.message, missing: req1.missing });
          }
        }
      }

      // ══ إكمالُ اتساق الكلفة — الاتجاهُ الثاني (تصحيحٌ لاحقٌ على PR #267،
      // 2026-08-31) ═══════════════════════════════════════════════════════
      // القلمُ بجانب الحالة يحرّك الإجماليَّ منذ هذا الفرع (`updateCaseCost`).
      // وهنا العكس: لمريضٍ بحالةٍ واحدةٍ لا غير، الإجماليُّ **هو** كلفةُ تلك
      // الحالة — فتُكتَب معه ذرّياً. ولمريضٍ بأكثر من حالة، لا شيءَ يُخمَّن:
      // `syncSoleCaseCost` تُبقي كلَّ حالةٍ كما هي وتُرجع `caseCostSync:
      // "ambiguous"` وحدها، تُترجَم هنا إلى ملاحظةٍ صريحة (نفسُ قناة
      // `costNote` القائمة أصلاً لقفل الطبيب) — لا صمتَ ولا كتابةً عشوائية.
      //  ══ **ومريضٌ له جهازٌ مُباع: الكلفةُ من «تصحيح سعر البيع» وحده** (§4.gh — قرارُ المالك ٢٠٢٦-١١-١٠) ══
      //  هذه الخانةُ كانت تحرّك الإجماليَّ وكلفةَ الحالة الوحيدة بلا السعر ولا الجهاز — ولا يراها حارسُ التصحيح (`manual_edit`)
      //  فيطرح الفرقَ مرّتين. فتغييرُها يُردّ هنا؛ وإرسالُها بقيمتها نفسِها (النموذجُ يرسل الكائنَ كاملاً) يمرّ.
      if (patch.totalCost !== undefined && patch.totalCost !== null
        && Math.round(Number(patch.totalCost)) !== Math.round(Number(existingPatient.totalCost ?? 0))) {
        //  **ولا يمرّ إلّا حين يذهب الفرقُ إلى قسمٍ بلا بيع** (مراجعة Codex على #730): `syncSoleCaseCost` يكتب القسمَ النشطَ الوحيد —
        //  فقسمٌ مُباعٌ مغلق والعلاجُ الطبيعيّ نشطٌ وحده يمرّ (الفرقُ له)، أمّا بلا قسمٍ نشط أو بأكثرَ من واحد فالإجماليُّ وحده يتحرّك
        //  وقسمُ البيع على رقمه، فيُطرح الفرقُ مرّتين عند التصحيح.
        const sold = await followupStore.salePriceCorrectablesForPatient(id);
        if (sold.length > 0) {
          const activeCases = (await storage.getCasesByPatientId(id)).filter((c: any) => c.status === "active");
          const goesToUnsoldCase = activeCases.length === 1 && !sold.some((x) => x.caseId === activeCases[0].id);
          if (!goesToUnsoldCase) {
            return res.status(409).json({
              code: "case_has_sale_price_correction", field: "totalCost",
              message: "لهذا المريض جهازٌ مُباع — الكلفةُ تُعدَّل من قلم «التكلفة» في بطاقة القسم أو من «تصحيح سعر البيع»، فيتحرّك سعرُ البيع وكلفةُ الجهاز وحسابُ المريض معاً.",
            });
          }
        }
      }
      const patient = await storage.updatePatient(id, patch, "manual_edit", null, undefined, true, null, sharedPhone);
      //  ══ **ولا يمرّ تعديلٌ بلا تدقيق** (قرارُ المالك ٢٠٢٦-١٠-٠٣، §4.bs) — بالقديم والجديد لِما تغيّر فعلاً. ══
      {
        //  والرقمُ المشترك يكتبه المخزنُ مع الهاتف (§4.ef) — فيُقرأ في السطر حين يُرسَل الهاتف.
        const diff = diffPatientEdit(existingPatient as any, (patient ?? {}) as any,
          [...Object.keys(patch), ...(patch.phone !== undefined ? ["phoneSharedWithPatientId", "phoneSharedRelation"] : [])]);
        if (diff.fields.length > 0) {
          await logAudit({
            entityType: "patient", entityId: id, action: "update",
            userId: branchSession?.userId ?? null, userName: branchSession?.displayName ?? null,
            branchId: existingPatient.branchId ?? null,
            oldValues: diff.oldValues, newValues: diff.newValues,
            ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
            notes: patientEditNote(diff),
          });
        }
      }
      const caseCostAmbiguousNote = (patient as any)?.caseCostSync === "ambiguous"
        ? "تحديث الإجماليّ لم يغيّر كلفة أيّ حالةٍ بعينها — لهذا المريض أكثر من حالة نشطة. عدّل كلفة الحالة المطلوبة من تبويبها في ملف المريض."
        : null;
      const caseFlagNote = orphanedFlags.length
        ? `لم يُطفَأ تصنيف ${orphanedFlags.join(" و")}: للمريض حالةٌ نشطة من هذا النوع.`
          + ` لسحب النوع كاملاً استعمل زرّ السلّة في بطاقة الحالة — يفحص السجلّ ويقول سبب المنع إن وُجد.`
        : null;
      const withNote = caseFlagNote ? { ...patient, caseFlagNote } : patient;
      res.json(costLockedByFollowup
        ? {
          ...withNote,
          costNote: "لم تُعدَّل الكلفة: للمريض جهازٌ ينتظر قرار البيع — احسمه أوّلاً من بطاقة «قرار المريض بعد المعاينة»: «إتمام البيع» (والسعرُ يُكتب فيه) أو «لم يشترِ»",
        }
        : caseCostAmbiguousNote
          ? { ...withNote, costNote: caseCostAmbiguousNote }
          : withNote);
    } catch (err) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.errors[0].message });
      // ══ رقمٌ مكرَّر على مريضٍ فعّالٍ آخر — لا يُكتب شيء ═════════════════
      //  الحارسُ يرمي **داخل** معاملة `storage.updatePatient` (حين تمسّ
      //  التعديلُ الهاتف)، فتتراجع المعاملةُ كاملةً — لا صفَّ نصفَ مُحدَّث.
      if (err instanceof PatientPhoneConflictError) {
        return res.status(409).json(await phoneConflictBody(req, err));
      }
      // ══ أو رقمٌ محجوزٌ لمريضٍ **محذوف** — نفسُ حجز الهويّة، على التعديل
      //  أيضاً (تصحيحٌ لاحقٌ ثانٍ، ٢٠٢٦-٠٩-٠٨) ═══════════════════════════
      //  رسالةُ السلّة الآمنة نفسُها — لا كشفَ اسمٍ ولا رقمٍ ولا فرع. الشرحُ
      //  الكامل في `patients/duplicate_guard.ts`.
      if (err instanceof PatientPhoneTrashConflictError) {
        return res.status(409).json({ message: err.message, code: "patient_phone_trash_conflict" });
      }
      // ══ **وفشلُ التعديل يُقال أيضاً** — نفسُ علّة الإنشاء ═══════════════
      //  `throw` في معالجٍ غير متزامن = رفضٌ غير ملتقَط: الخدمةُ حيّة
      //  **والطلبُ بلا ردّ**، فينتظر الموظّفُ ولا يعرف أحُفظ التعديلُ أم لا.
      //  والمعاملةُ تراجعت كاملةً — الصفُّ وجهةُ الاتصال معاً — فالملفُّ
      //  على حالته القديمة المتّسقة، وإعادةُ المحاولة نظيفة.
      console.error("Error updating patient:", err);
      return res.status(500).json({ message: "تعذّر حفظ التعديل — لم يُحفظ شيء، أعد المحاولة" });
    }
  });

  /**
   * **الحذفُ العاديُّ صار سلّةً** (ترحيل ٠٦٨) — البابُ نفسُه والزرُّ نفسُه،
   * والأثرُ صار قابلاً للرجوع ثلاثين يوماً.
   *
   * ولا شيءَ هنا ينادي الكاسكيدَ الهادم: `storage.deletePatient` بابُها
   * الوحيد صار «حذف نهائي» في `/api/patient-trash/:id/purge`.
   *
   * **والصلاحيةُ مفتاحُ «حذف المرضى»** (`canTrashPatients`، §4.ar البند ٢٤): مسؤولٌ عام ·
   * أو مَن مفتاحُه مُشغَّل، في نطاقه. (كانت روليّةً والمفتاحُ لا يقرؤه شيء.)
   * وكلُّ الحراسة في `deleteDecision` **تحت القفل** لا هنا.
   */
  app.delete(api.patients.delete.path, isAuthenticated, async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ message: "معرّف غير صالح" });
    try {
      const out = await softDeletePatient({
        patientId: id,
        reason: (req.body as any)?.reason,
        actor: trashActor(req),
      });
      res.json({ ok: true, ...out });
    } catch (err: any) {
      if (err instanceof TrashError) return res.status(err.status).json({ message: err.message });
      console.error("Error deleting patient:", err);
      res.status(500).json({ message: "فشل في حذف المريض. حاول مرة أخرى." });
    }
  });

  // Financial summary for a single patient — fast read used by inline
  // guidance hints (e.g. "this patient has 2 overdue invoices, are you
  // sure you want to create a new one?"). Returns only aggregate
  // counts; the caller can drill into specific invoices via existing
  // endpoints if needed.
  app.get("/api/patients/:id/financial-summary", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const id = parseInt(req.params.id);
    if (!Number.isFinite(id)) {
      return res.status(400).json({ error: "معرّف غير صالح" });
    }

    //  **المفتاحُ يحكم** (قرارُ المالك ٢٠٢٦-٠٩-٣٠، تدقيقُ لوحة الصلاحيات): ملخّصٌ ماليّ ⟵ «عرض المدفوعات».
    if (!isAdmin && branchSession?.permissions?.canViewPayments !== true) {
      return res.status(403).json({ error: "ليس لديك صلاحية عرض المدفوعات" });
    }

    const patient = await storage.getPatient(id);
    if (!patient) return res.status(404).json({ error: "المريض غير موجود" });

    // Branch isolation: a non-admin must not learn about patients
    // outside their branch — even just their financial summary.
    //  ══ **وبالقاعدة التي تفتح الملفَّ نفسَه** (ترحيل ٠٨٠ — إصلاحٌ
    //  ٢٠٢٦-٠٩-٢٤) ══════════════════════════════════════════════════════
    //  كان الشرطُ `patient.branchId !== branchSession.branchId` — فرعُ
    //  التسجيل وحده. والنطاقُ الآن هو نطاقُ `GET /api/patients/:id` بحرفه:
    //  مسؤولٌ أو جلسةٌ بلا فرعٍ ⟶ يمرّ كما كان، وإلّا فرعُ الجلسة ويصل
    //  الملفَّ بفرع التسجيل **أو** إتاحةٍ صريحة.
    const summaryScope: number[] | null =
      isAdmin || !branchSession?.branchId ? null : [Number(branchSession.branchId)];
    if (!(await scopeReachesPatient(summaryScope, patient))) {
      return res.status(403).json({ error: "لا يمكنك الوصول لهذا المريض" });
    }

    await followPatientFileSafely(id);
    const [allInvoices, allPayments] = await Promise.all([
      storage.getInvoices(undefined, undefined, id),
      storage.getPaymentsByPatientId(id),
    ]);

    const now = new Date();
    let unpaidCount = 0;
    let totalDue = 0;
    let overdueCount = 0; // > 30 days old and still owed
    let oldestUnpaidDate: string | null = null;
    let totalInvoicePaid = 0; // sum of all invoice.paidAmount
    let totalInvoiced = 0; // sum of all invoice.total
    let activeInvoiceCount = 0; // ما ليس ملغى — لتنبيه الفاتورة المكرّرة (§4.ke التكملة ٣)

    for (const inv of allInvoices) {
      totalInvoicePaid += inv.paidAmount || 0;
      totalInvoiced += inv.total;
      if (inv.status !== "cancelled") activeInvoiceCount += 1;
      const due = inv.total - (inv.paidAmount || 0);
      if (due <= 0) continue;
      unpaidCount += 1;
      totalDue += due;
      const ageDays = Math.floor(
        (now.getTime() - new Date(inv.invoiceDate).getTime()) / (24 * 60 * 60 * 1000)
      );
      if (ageDays > 30) overdueCount += 1;
      if (!oldestUnpaidDate || inv.invoiceDate < oldestUnpaidDate) {
        oldestUnpaidDate = inv.invoiceDate;
      }
    }

    //  ══ **المالُ المقبوض كلُّه صفوفٌ في `payments` — فهو وحدَه المجموع** (§4.ar البند ١٤) ══
    //  كان المجموعُ «دفعاتُ الجلسات + `invoice.paidAmount`». لكنّ كلَّ قبضٍ على فاتورة يكتب صفَّ دفعةٍ
    //  حقيقيّاً (`applyInvoiceCashTx`)، والرصيدُ السابق المطبَّق على فاتورة **هو** دفعاتٌ قائمة — فكلا
    //  شقَّي `paidAmount` داخلٌ في `payments` أصلاً، وجمعُهما يعدّ مالَ الفاتورة مرّتين. وكذلك عددُ
    //  الدفعات وتاريخُ آخرها.
    const sessionPaid = allPayments.reduce((s, p) => s + p.amount, 0);
    const totalPaidLifetime = sessionPaid;
    const totalPaymentEvents = allPayments.length;

    const lastPaymentDate = allPayments.length > 0
      ? allPayments
          .map((p) => new Date(p.date).toISOString())
          .sort()
          .reverse()[0]
      : null;

    // Available credit = session payments that haven't been
    // allocated to any invoice yet. This is what we'd auto-apply
    // to the next invoice the accountant creates.
    const availableCredit = Math.max(0, sessionPaid - totalInvoicePaid);

    res.json({
      patientId: id,
      unpaidCount,
      totalDue,
      overdueCount,
      oldestUnpaidDate,
      // Lifetime totals across the two payment streams.
      totalPaidLifetime,
      sessionPaid,
      invoicePaid: totalInvoicePaid,
      totalInvoiced,
      activeInvoiceCount,
      paymentCountLifetime: totalPaymentEvents,
      lastPaymentDate,
      totalCost: patient.totalCost ?? 0,
      // How much of the patient's session payments hasn't been
      // applied to any invoice yet — will auto-apply on next
      // invoice issuance.
      availableCredit,
    });
  });

  // New Service (add service to existing patient).
  // Only service types WITHOUT a dedicated flow live here: physio session
  // top-ups, consultations, and the misc catch-all. Device work is refused —
  // maintenance goes through the visit modal (order + expert + fee), and a
  // new prosthetic goes through doctor exam → تخصيص (the only booking point).
  app.post("/api/patients/:id/new-service", isAuthenticated, async (req, res) => {
    try {
      // Same gate as add-case-type/price-physio: this books money onto the
      // patient's record, so it takes the patient-writing permission.
      const branchSession = (req.session as any).branchSession;
      const isAdmin = branchSession?.isAdmin;
      //  `canAddPatients` وحدها — لا منحَ دورٍ إضافي (إصلاحٌ 2026-09-01).
      const canAccess = isAdmin || Boolean(branchSession?.permissions?.canAddPatients);
      if (!canAccess) return res.status(403).json({ message: "غير مصرح" });

      const patientId = Number(req.params.id);
      const { serviceType, notes, paymentTreatmentType, sessionCount, treatmentEntries } = req.body;
      const serviceCost = Math.max(0, Math.round(Number(req.body?.serviceCost) || 0));

      // ONE CLICK = ONE SERVICE. The form mints a token when it opens and sends
      // it with the request; the first arrival claims it, any repeat of that
      // same submission is answered without writing a second time. Proven need:
      // patient امل عويز carries two identical 12,500 entries 17 seconds apart,
      // and reception reports one click producing two services after an error.
      // Claiming BEFORE any write is what makes it safe — the duplicate never
      // reaches the money.
      const submissionToken = typeof req.body?.submissionToken === "string"
        ? req.body.submissionToken.trim().slice(0, 100)
        : "";

      // ══ **التذكرةُ وكلُّ ما يليها معاملةٌ واحدة** (تصحيحٌ تشغيليّ) ══════
      //  كانت التذكرةُ تُسكّ بنداءٍ مستقلّ يلتزم فوراً — **قبل** أن يُعرَف
      //  أنجحت الكتابةُ التي تليه أم فشلت. فخصمٌ رُفض (سببٌ ناقص، سعرٌ بائت
      //  لمتابعةٍ تحوّلت أثناء الحفظ) كان يُبقي التذكرةَ محجوزةً إلى الأبد
      //  بلا أن تحمل خدمةً وقعت فعلاً — وإعادةُ الإرسال بعد تصحيح الخطأ
      //  بنفس التذكرة تُقرأ «مسجَّلة سابقاً» **كذباً**، والخدمةُ لم تُكتب
      //  قطّ. فصار السكُّ والتحقّقُ كلُّه والكتابةُ (فوراً كخصمٍ أو كسعرٍ
      //  كامل) **معاملةً واحدة**: فشلٌ في أيّ خطوةٍ يرجع الجميع معاً — لا
      //  صفَّ توكنٍ يتيماً، ولا نصفَ كتابة، ولا نجاحاً كاذباً على إعادة
      //  إرسالٍ صحيحة.
      const result = await db.transaction(async (tx) => {
        if (submissionToken) {
          const claimed = await tx.execute(sql`
            INSERT INTO submission_tokens (token, scope)
            VALUES (${submissionToken}, ${"new_service"})
            ON CONFLICT (token) DO NOTHING
            RETURNING token
          `);
          if ((claimed.rowCount ?? 0) === 0) {
            // Already applied. Report success — the service the user asked for
            // does exist — but write nothing and say so plainly.
            return { kind: "duplicate" as const };
          }
        }

        const patient = await storage.getPatient(patientId, tx);
        if (!patient) {
          throw new NewServiceError("Patient not found", 404);
        }

        // Branch isolation — and every row this writes is pinned to the
        // patient's own branch, never a branch id from the request body.
        const allowedNs = accessibleBranchesFor(req);
        if (!(await reachesPatient(req, patient))) {
          throw new NewServiceError("غير مصرح لك بهذا الفرع", 403);
        }
        if (await adminBranchChoiceNeeded(req, patient)) {
          throw new NewServiceError(ADMIN_BRANCH_CHOICE_ERROR, 409);
        }

        if (NEW_SERVICE_REDIRECTS[serviceType]) {
          throw new NewServiceError(NEW_SERVICE_REDIRECTS[serviceType], 400);
        }
        const serviceLabel = NEW_SERVICE_LABELS[serviceType];
        if (!serviceLabel) throw new NewServiceError("نوع الخدمة غير صالح", 400);

        // «جلسات علاج إضافية» تفترض خطّة قائمة تُزاد عليها. ومريضٌ بلا حالة
        // علاج طبيعي ليس له ما يُزاد: الجلسات تُقيَّد على حالةٍ لا وجود لها،
        // وعدّاد الجلسات يقرأ شراءً لخيطٍ لم يُفتح. الموزِّع يعطّل الخيار في
        // الواجهة — وهذا الحارس هو الذي يجعله ثابتاً في العمل لا في الشاشة:
        // نداءٌ مباشر أو نافذةٌ قديمة لا يستطيعان تجاوزه.
        // (والاستشارة و«خدمة أخرى» لا تشترطان شيئاً — لم تُمَسّا.)
        if (serviceType === "additional_therapy" && !patient.isPhysiotherapy) {
          throw new NewServiceError("يجب تفعيل حالة العلاج الطبيعي للمريض أولاً", 400);
        }

        //  **النوعُ المتقاعد يردّ الطلبَ كلَّه** (§4.fx — مراجعةُ Codex) — لا يُسقَط سطرُه بصمتٍ وينجح الباقي.
        const retiredInSale = retiredTypeInEntries(treatmentEntries);
        if (retiredInSale) throw new NewServiceError(RETIRED_TYPE_ERROR(retiredInSale), 400);
        const entries = normalizeEntries(treatmentEntries);

        // ══ ── **الاتفاقُ الذي أبرمه الاستقبال** ── ═══════════════════════
        //  الموظّفُ هو مَن يكلّم المريض ويعرف على كم اتّفقا: ٢٥,٠٠٠ أو
        //  ١٢,٥٠٠ أو مجّاناً. وقبل هذا لم يكن له حقلٌ يقوله فيه — تُنفَّذ
        //  الخدمةُ بسعرها الكامل ثم **يخمّن المديرُ الاتفاقَ لاحقاً**.
        //
        //  **والسعرُ الكامل يمضي فوراً** كما كان: خمسون مريضاً في اليوم لا
        //  يمرّون بطابور، والطابورُ للاستثناء وحده.
        //
        //  **والسعرُ الأصليّ يُحسب في الخادم** من جدول الأسعار المشترك لا
        //  يُقبل من العميل: وإلّا لأمكن إعلانُ أصلٍ ملفَّق يجعل الخصمَ يبدو
        //  صغيراً. والصفرُ وحده لا يعني «مجّاناً» — المجّانيّ يُختار صراحةً.
        const dsc = req.body?.discount;
        const wantsFree = dsc?.isFree === true;
        const isPhysioService = serviceType === "additional_therapy";

        // ══ **البنودُ تُعاد بناؤها في الخادم** — ولا كلفةَ سطرٍ تُصدَّق ═══
        //  العميلُ يرسل `cost` لكلّ بند. وهو **عرضٌ لا حقيقة**: نافذةٌ قديمة
        //  أو طلبٌ مُلفَّق يرسل ١٠٠,٠٠٠ لجلسةٍ سعرُها ٢٥,٠٠٠، فتنحرف كلفةُ
        //  الحالة عن كلفة المريض ويظهر «باقٍ عليه» وهميّ. فالقيمةُ الوحيدة
        //  المصدَّقة هي **نوعُ العلاج وعددُ الجلسات**، والسعرُ من الجدول.
        const canonEntries = isPhysioService
          ? (entries ?? [])
            .filter((e) => e.treatmentType && PHYSIO_TREATMENT_TYPES.includes(e.treatmentType))
            .map((e) => ({
              treatmentType: e.treatmentType,
              sessionCount: e.sessionCount,
              //  **سطرُ «منها مهداة»** (§4.ht): كلفتُه صفر من الجدول نفسِه، ويبقى عَلَمُه حتى صفّ الدفعة.
              cost: physioEntryCost({
                treatmentType: e.treatmentType as string, sessionCount: e.sessionCount, isFree: e.isFree === true,
              }),
              ...(e.isFree === true ? { isFree: true } : {}),
            }))
          //  «منها مهداة» لجلسات العلاج الطبيعي وحدها (§4.ht) — لا هديةَ سطرٍ في الاستشارة و«خدمة أخرى».
          : (entries ?? []).filter((e) => e.treatmentType).map(({ isFree: _f, ...e }) => e);
        const validEntries = canonEntries;
        const stdPrice = isPhysioService
          ? canonEntries.reduce((s, e) => s + e.cost, 0)
          : serviceCost;
        const wantsCut = dsc && dsc.finalPrice !== undefined && dsc.finalPrice !== null
          && dsc.finalPrice !== "" && Number(dsc.finalPrice) !== stdPrice;

        // ══ **ولا سعرَ أقلَّ من القياسيّ يمرّ إلّا من باب الخصم** ═════════
        //  حقلُ «تكلفة الخدمة» كان يقبل التحرير للجلسات الإضافية، فيكتب
        //  الموظّفُ ١٢,٥٠٠ بدل ٢٥,٠٠٠ ويترك حقولَ الخصم فارغة — **فتُنفَّذ
        //  الخدمةُ مخفَّضةً بلا خصمٍ مسجَّل**، فيضيع أثرُه الهيكليّ كلُّه.
        //
        //  فالقياسيُّ هو الحاكم هنا: كلُّ تخفيضٍ يمرّ من باب الخصم أو لا يمرّ.
        //  **والرفضُ الصريح لا التصحيحُ الصامت**: نافذةٌ قديمة عرضت ١٢,٥٠٠
        //  ثم نُفِّذت ٢٥,٠٠٠ تجعل الموظّفَ يقول للمريض غيرَ ما وقع.
        //  **(تصحيحٌ لاحق)**: نصُّ الرسالة كان يقول «فيُعتمَد» — بقيّةٌ من
        //  قبل تقاعد اعتماد الخصم الحيّ (٢٦٠). لا اعتمادَ بعد اليوم، والخصمُ
        //  يُطبَّق فوراً عند الحفظ — والرسالةُ صارت تقوله صراحةً.
        if (isPhysioService && !wantsFree && !wantsCut && serviceCost !== stdPrice) {
          throw new NewServiceError(
            `سعر الجلسات ${stdPrice.toLocaleString("en-US")} د.ع.`
            + ` وأيّ مبلغ أقلّ يُسجَّل من «خصم أو خدمة مجّانية» ويُطبَّق مباشرةً عند الحفظ —`
            + ` لا يُكتب في حقل الكلفة. حدّث الصفحة وأعد المحاولة.`,
            400);
        }
        if (isPhysioService && (wantsFree || wantsCut)) {
          if (!(stdPrice > 0)) {
            throw new NewServiceError(
              "السعر الأصلي يجب أن يكون موجباً — اختر نوع العلاج وعدد الجلسات أولاً", 400);
          }
          //  **التطبيقُ فوريّ دائماً** (قرارُ المالك ٢٠٢٦-٠٨-٢٨) — لا طابورَ
          //  اعتمادٍ للخصم بعد اليوم: مَن وصل هنا اجتاز `canAccess` أعلاه
          //  بالفعل، وهي نفسُ بوّابة السعر الكامل تماماً — فلا فحصَ ثانياً.
          //  **وبمعاملة `tx` نفسِها التي سكّت التذكرة** (`...Tx` لا الغلاف
          //  الذي يفتح معاملته الخاصّة) — فرفضُ الخصم يرجع التذكرةَ معه.
          const out = await discountStore.applyDiscountImmediatelyTx(tx, {
            //  **فرعُ الحركة لا فرعُ التسجيل** (§4.ax): الخصمُ يحمل فرعَه، وتنفيذُه يكتب الخدمةَ ودفعتَها فيه.
            patientId, department: "physiotherapy", branchId: await actingBranchFor(req, patient),
            //  **مرجعٌ من رمز الإرسالة**: ضغطةٌ واحدة = طلبٌ واحد.
            contextRef: newServiceDiscountRef(submissionToken, serviceType),
            originalPrice: stdPrice,
            finalPrice: wantsFree ? 0 : Number(dsc.finalPrice),
            isFree: wantsFree,
            reason: String(dsc?.reason ?? ""),
            note: typeof dsc?.note === "string" && dsc.note.trim() ? dsc.note.trim() : null,
            //  **ولا سعرَ في الحمولة**: المطبَّقُ على الصفّ هو المصدر.
            payload: {
              kind: "new_service", serviceType,
              entries: validEntries.map((e) => ({
                treatmentType: e.treatmentType, sessionCount: e.sessionCount,
                ...((e as any).isFree === true ? { isFree: true } : {}),
              })),
              serviceNotes: notes ?? null,
              paymentTreatmentType: paymentTreatmentType ?? null,
              sessionCount: sessionCount ?? null,
              //  **حقيقةُ الدفع لا السعرُ المتَّفق عليه**: نفسُ الحقل الذي
              //  يرسله المسارُ كاملُ السعر أدناه — لا افتراضَ أن الخصمَ يعني
              //  قبضاً كاملاً. **ويُحتَرَم في مسار البنود أيضاً** (تصحيحٌ
              //  تشغيليّ — صدقُ الإيصال): يُوزَّع تناسبياً على البنود بدل
              //  أن تُقيَّد حصّةُ كلّ بندٍ من الكلفة دفعةً كاملة.
              initialPayment: req.body?.initialPayment ?? null,
            },
            actor: {
              userId: branchSession?.userId ?? null,
              userName: branchSession?.displayName ?? null,
            },
            audit: {
              ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
              note: (row) => discountAuditNote(row, "تطبيقٌ فوريّ"),
            },
          });
          return {
            kind: "discount" as const,
            discountRequestId: out.request.id,
            newTotalCost: out.applied?.newTotalCost ?? patient.totalCost ?? 0,
            openedPhysiotherapyCase: out.applied?.openedPhysiotherapyCase ?? false,
            createdPayments: (out.applied?.createdPayments ?? []) as any[],
          };
        }

        //  ══ **الكتابةُ الواحدة** — لا نسخةَ ثانية من محاسبة الخدمة ═════════
        //  نفسُ الدالّة التي يناديها اعتمادُ الخصم. فمَن يصلح إحداهما يصلحهما،
        //  ولا تنحرف واحدةٌ عن الأخرى بعد أوّل تعديل. **وبمعاملة `tx` نفسِها**
        //  — لنفس سبب فرع الخصم أعلاه: رفضٌ يرجع التذكرةَ معه.
        const done = await executeNewService({
          patientId,
          serviceType,
          //  **فرعُ الحركة** (ترحيل ٠٨٠): خدمةٌ جديدة تُسجَّل في فرع الموظّف
          //  الذي قدّمها، لا في فرع تسجيل المريض.
          actingBranchId: await actingBranchFor(req, patient),
          //  **القياسيُّ للجلسات، والمُدخَلُ لما عداها**: الاستشارةُ و«خدمة
          //  أخرى» بلا جدولِ أسعارٍ يحكمها، فيبقى مبلغُها قرارَ الموظّف كما كان.
          serviceCost: isPhysioService ? stdPrice : serviceCost,
          entries: isPhysioService ? canonEntries : entries,
          notes: notes ?? null,
          paymentTreatmentType: paymentTreatmentType ?? null,
          sessionCount: sessionCount ?? null,
          initialPayment: req.body?.initialPayment ?? null,
          actor: {
            userId: branchSession?.userId ?? null,
            userName: branchSession?.displayName ?? null,
          },
          audit: { ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null },
          tx,
        });
        return {
          kind: "full" as const,
          newTotalCost: done.newTotalCost,
          openedPhysiotherapyCase: done.openedPhysiotherapyCase,
          createdPayments: done.createdPayments,
        };
      });

      //  ══ **القيدُ المحاسبيّ بعد الالتزام — كبقيّة أبواب القبض** (٢٠٢٦-٠٩-٢٧) ══
      //  كانت دفعاتُ هذا البابِ تُكتب ولا يُكتب قيدُها، فتغيب عن قائمة الدخل
      //  وميزان المراجعة. وفشلُ القيد لا يُسقط دفعةً ثبتت.
      if (result.kind === "full" || result.kind === "discount") {
        await journalNewServicePayments(result.createdPayments, branchSession?.userId ?? null);
      }

      if (result.kind === "duplicate") {
        return res.json({
          success: true,
          duplicate: true,
          message: "هذه الخدمة مسجَّلة سابقاً — لم تُضف مرّتين",
        });
      }
      //  خدمةٌ بجلساتٍ مدفوعة شراء ⟵ «نزّل التطبيق للمريض» (بوابةُ المريض) — والمُهدى وحده لا، والتبرّعُ «مجاني» كلُّه لا،
      //  **والخصمُ الجزئيّ شراء** (مراجعةُ البوابة: كان الردُّ المبكّر للخصم يتجاوز الإعلان).
      {
        const paidSessions = Array.isArray(treatmentEntries)
          ? treatmentEntries.reduce((n: number, e: any) => n + (e?.isFree === true ? 0 : Math.max(0, Number(e?.sessionCount) || 0)), 0)
          : Math.max(0, Number(sessionCount) || 0);
        const fullyFree = result.kind === "discount" && req.body?.discount?.isFree === true;
        if (paidSessions > 0 && !fullyFree) notePortalInvite(patientId);
      }
      if (result.kind === "discount") {
        return res.status(201).json({
          success: true,
          discountRequestId: result.discountRequestId,
          newTotalCost: result.newTotalCost,
          openedPhysiotherapyCase: result.openedPhysiotherapyCase,
        });
      }
      res.json({
        success: true,
        newTotalCost: result.newTotalCost,
        openedPhysiotherapyCase: result.openedPhysiotherapyCase,
      });
    } catch (err: any) {
      if (err instanceof NewServiceError) {
        return res.status(err.status).json({ message: err.message });
      }
      //  **الخصمُ قد يفشل من داخل المعاملة نفسِها** — سببٌ ناقص، سعرٌ بائت،
      //  متابعةٌ تحوّلت. يُلتقَط هنا بنفس الاسم الذي كانت النقطةُ تلتقطه به
      //  محلّياً قبل هذا التصحيح (نمطُ `/price-physio` أدناه) — فلا يسقط
      //  خطأُ خصمٍ صحيح في ٥٠٠ عامّ.
      if (err?.name === "DiscountError") {
        return res.status(err.status).json({ message: err.message });
      }
      console.error("Error adding new service:", err);
      res.status(500).json({ message: "حدث خطأ أثناء إضافة الخدمة" });
    }
  });

  // Adds a case type to an EXISTING patient (one person = one record).
  // E.g. a physiotherapy patient who now needs a medical support: instead of
  // opening a duplicate patient file, the same record gains the new type,
  // and for manufacturing types a work order is created for ONE expert —
  // all atomically.
  // ---- "الكلفة والجلسات": post-exam physiotherapy pricing ---------------------
  // Mirrors the أطراف/مساند تخصيص model: the patient is REGISTERED without a
  // cost; after the doctor's exam reception opens this from the registry,
  // enters the treatment types + session counts, and the server computes the
  // cost from the shared price table (روبوت 50k، أجهزة/تمارين/أبر 25k،
  // استشارة 0) — prices are NEVER trusted from the client. Atomic: bumps
  // totalCost, records treatmentType/sessionCount on the patient, and tops up
  // the physiotherapy case cost by the same amount so sum(cases) stays in step.
  app.post("/api/patients/:id/price-physio", isAuthenticated, async (req, res) => {
    try {
      const branchSession = (req.session as any).branchSession;
      const isAdmin = branchSession?.isAdmin;
      //  `canAddPatients` وحدها — لا منحَ دورٍ إضافي (إصلاحٌ 2026-09-01).
      const canAccess = isAdmin || Boolean(branchSession?.permissions?.canAddPatients);
      if (!canAccess) return res.status(403).json({ message: "غير مصرح" });

      const patientId = Number(req.params.id);
      const patient = await storage.getPatient(patientId);
      if (!patient) return res.status(404).json({ message: "المريض غير موجود" });
      if (!patient.isPhysiotherapy) return res.status(400).json({ message: "هذه الميزة لمرضى العلاج الطبيعي" });
      const allowedPp = accessibleBranchesFor(req);
      if (!(await reachesPatient(req, patient))) {
        return res.status(403).json({ message: "غير مصرح لك بهذا الفرع" });
      }
      if (await adminBranchChoiceNeeded(req, patient)) {
        return res.status(409).json({ message: ADMIN_BRANCH_CHOICE_ERROR });
      }

      const rawEntries = Array.isArray(req.body?.entries) ? req.body.entries : [];
      //  **النوعُ المتقاعد يردّ الطلبَ كلَّه** (§4.fx — مراجعةُ Codex) — لا يُسقَط سطرُه بصمتٍ ويُباع الباقي.
      const retiredInPricing = retiredTypeInEntries(rawEntries);
      if (retiredInPricing) return res.status(400).json({ message: RETIRED_TYPE_ERROR(retiredInPricing) });
      const entries = rawEntries
        .map((e: any) => ({
          treatmentType: String(e?.treatmentType || ""),
          sessionCount: Math.max(0, Math.floor(Number(e?.sessionCount) || 0)),
          isFree: Boolean(e?.isFree),
          //  سطرُ «منها مهداة» (§4.ht) — يُكتب له صفُّ هديةٍ يعرفه الاسترجاع.
          ...(e?.isFree === true ? { giftLine: true } : {}),
        }))
        .filter((e: any) => PHYSIO_TREATMENT_TYPES.includes(e.treatmentType) && e.sessionCount > 0);
      if (entries.length === 0) return res.status(400).json({ message: "أدخل نوع علاج وعدد جلسات صحيحاً" });

      // SERVER-side pricing from the shared table.
      const totalCost = entries.reduce((s: number, e: any) => s + physioEntryCost(e), 0);
      const totalSessions = entries.reduce((s: number, e: any) => s + e.sessionCount, 0);
      //  ما يُشترى منها — «منها مهداة» ليست شراءً (البند ١).
      const paidSessions = entries.reduce((s: number, e: any) => s + (e.isFree ? 0 : e.sessionCount), 0);
      const typesJoined = Array.from(new Set<string>(entries.map((e: any) => e.treatmentType))).join("، ");

      // ══ خصمٌ أو تبرّع؟ ⟶ بابُ الاعتماد. وإلّا فالمسارُ كما هو حرفاً ══════
      // **والفرقُ يُقاس على السعر المحسوب من الجدول** — لا على رقمٍ يعلنه
      // العميل: لو قُبل «السعر الأصلي» من الطلب لأمكن تضخيمُه ليبدو الخصمُ
      // صغيراً وهو كبير.
      //
      // وجلساتُ «إضافة جلسات مجانية» تبقى كما كانت تماماً: هي بنودٌ بلا
      // كلفة داخل الدورة، وقد دخلت `totalCost` بصفرها. والخصمُ هنا شيءٌ
      // آخر: تخفيضُ **ثمن الخدمة** كلِّها، وله سببُه ومعتمِدُه.
      const dsc = req.body?.discount;
      const wantsFree = dsc?.isFree === true;
      const wantsCut = dsc && dsc.finalPrice !== undefined && dsc.finalPrice !== null
        && dsc.finalPrice !== "" && Number(dsc.finalPrice) !== totalCost;
      if (wantsFree || wantsCut) {
        try {
          //  **التطبيقُ فوريّ دائماً** — `canAccess` أعلاه (نفسُ بوّابة
          //  الحفظ بلا خصم) فحصت الإذنَ بالفعل، فلا فحصَ ثانياً هنا.
          const out = await discountStore.applyDiscountImmediately({
            patientId, department: "physiotherapy", branchId: await actingBranchFor(req, patient),
            contextRef: null,
            originalPrice: totalCost,
            finalPrice: wantsFree ? 0 : Number(dsc.finalPrice),
            isFree: wantsFree,
            reason: String(dsc?.reason ?? ""), note: strOrNull(dsc?.note),
            payload: { entries },
            actor: { userId: branchSession?.userId ?? null, userName: branchSession?.displayName ?? null },
            //  **سطرُ التدقيق يُكتب داخل المعاملة** — فلا كلفةٌ تُقيَّد
            //  بإذنٍ لا أثرَ له، ولا رسالةُ فشلٍ بعد نجاح.
            audit: {
              ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
              note: (row: any) => discountAuditNote(row, "تطبيقٌ فوريّ"),
            },
          });
          //  الخصمُ الجزئيّ شراء ⟵ «نزّل التطبيق للمريض»؛ والتبرّعُ كلُّه لا.
          if (!wantsFree && paidSessions > 0 && Number(dsc.finalPrice) > 0) notePortalInvite(patientId);
          //  والخصمُ والتبرّعُ يضيفان جلساتٍ كذلك ⟵ «ترتيب مواعيد الجلسات» (مراجعةُ الفرع).
          noteSessionSeries(patientId);
          return res.json({
            ok: true,
            discountRequestId: out.request.id,
            totalCost: out.request.approvedFinalPrice ?? 0,
            patient: out.applied?.patient ?? null,
          });
        } catch (e: any) {
          if (e?.name === "DiscountError") return res.status(e.status).json({ message: e.message });
          throw e;
        }
      }

      const updated = await storage.pricePhysiotherapy(patientId, {
        entries, totalCost, totalSessions, treatmentType: typesJoined,
        //  **فرعُ الحركة** (§4.ax): قيدُ الكلفة في فرع الموظّف الذي سعّر — لا في فرع تسجيل المريض.
        branchId: await actingBranchFor(req, patient),
      });

      await logAudit({
        entityType: "patient", entityId: patientId, action: "update",
        userId: branchSession?.userId ?? null, userName: branchSession?.displayName ?? null,
        branchId: patient.branchId, ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        notes: `تسعير علاج طبيعي بعد الفحص: ${typesJoined} — ${totalSessions} جلسة بكلفة ${totalCost.toLocaleString("en-US")} د.ع`,
      });
      //  تسعيرُ الجلسات شراء ⟵ «نزّل التطبيق للمريض» (بوابةُ المريض).
      if (paidSessions > 0 && totalCost > 0) notePortalInvite(patientId);
      noteSessionSeries(patientId);
      res.json({ ok: true, totalCost, patient: updated });
    } catch (err) {
      console.error("Error pricing physiotherapy:", err);
      res.status(500).json({ message: "تعذّر حفظ التسعير" });
    }
  });

  // ---- «تعديل خطة الجلسات»: fix the COUNTS, never the money ------------------
  // The escape hatch for patients priced before migration 036, whose session
  // counts were charged for and then discarded, and for any later correction
  // ("we agreed on 12, not 10"). It writes the plan and the plan text — and
  // deliberately touches neither total_cost nor the cost ledger, so a counter
  // correction can never move a dinar.
  app.put("/api/patients/:id/physio-plan", isAuthenticated, async (req, res) => {
    try {
      const branchSession = (req.session as any).branchSession;
      const isAdmin = branchSession?.isAdmin;
      //  `canAddPatients` وحدها — لا منحَ دورٍ إضافي (إصلاحٌ 2026-09-01).
      const canAccess = isAdmin || Boolean(branchSession?.permissions?.canAddPatients);
      if (!canAccess) return res.status(403).json({ message: "غير مصرح" });

      const patientId = Number(req.params.id);
      const patient = await storage.getPatient(patientId);
      if (!patient) return res.status(404).json({ message: "المريض غير موجود" });
      if (!patient.isPhysiotherapy) return res.status(400).json({ message: "هذه الميزة لمرضى العلاج الطبيعي" });
      const allowedPp = accessibleBranchesFor(req);
      if (!(await reachesPatient(req, patient))) {
        return res.status(403).json({ message: "غير مصرح لك بهذا الفرع" });
      }

      const raw = Array.isArray(req.body?.entries) ? req.body.entries : [];
      //  **النوعُ المتقاعد يبقى لمن كان في خطّته** (§4.fx): تعديلُ خطّة مريضٍ اشترى «تمارين مع أجهزة» لا يُسقط سطرَه بصمت،
      //  ولا يضيفه لمن لم يكن له — فهو لا يُباع بعد اليوم.
      const ownRetired = new Set((Array.isArray(patient.physioPlan) ? patient.physioPlan as any[] : [])
        .map((e: any) => String(e?.treatmentType || "").trim()).filter((t: string) => PHYSIO_RETIRED_TREATMENT_TYPES.includes(t)));
      const cleaned = raw
        .map((e: any) => ({
          treatmentType: String(e?.treatmentType || "").trim(),
          sessionCount: Math.max(0, Math.floor(Number(e?.sessionCount) || 0)),
        }))
        .filter((e: any) => (PHYSIO_TREATMENT_TYPES.includes(e.treatmentType) || ownRetired.has(e.treatmentType)) && e.sessionCount > 0);
      // Replace, don't merge: this dialog shows the current plan and saves what
      // the user sees, so merging would silently double what they just edited.
      const plan = mergePhysioPlan(null, cleaned);

      //  ══ **والخطةُ المؤلَّفة ترفع أوسمةَ الاشتقاق معها** ═══════════════
      //  هذه الشاشةُ **تستبدل** الخطةَ بما كتبه الموظّف، فلا يبقى سطرٌ فيها
      //  مُشتقّاً من دفعةٍ بعينها. وإبقاءُ `plan_credited` كان يجعل تصحيحاً
      //  لاحقاً يطرح من رقمٍ لم يُبنَ منه فيهدم تصحيحَ الموظّف — راجع
      //  `storage.clearPhysioPlanProvenanceTx`. **والاثنان في معاملةٍ
      //  واحدة**: رفعُ وسمٍ عن خطةٍ لم تُستبدَل عيبٌ بالقدر نفسِه.
      const updated = await db.transaction(async (tx) => {
        await storage.clearPhysioPlanProvenanceTx(tx, patientId);
        return await storage.updatePatient(patientId, {
          physioPlan: plan,
          treatmentType: describePhysioPlan(plan) || patient.treatmentType,
        } as any, "manual_edit", null, tx);
      });

      await logAudit({
        entityType: "patient", entityId: patientId, action: "update",
        userId: branchSession?.userId ?? null, userName: branchSession?.displayName ?? null,
        branchId: patient.branchId, ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        notes: `تعديل خطة الجلسات (بلا أثر مالي): ${describePhysioPlan(plan) || "—"}`,
      });
      res.json({ ok: true, patient: updated });
    } catch (err) {
      console.error("Error updating physio plan:", err);
      res.status(500).json({ message: "تعذّر حفظ خطة الجلسات" });
    }
  });

  app.post("/api/patients/:id/add-case-type", isAuthenticated, async (req, res) => {
    try {
      const branchSession = (req.session as any).branchSession;
      const isAdmin = branchSession?.isAdmin;
      //  `canAddPatients` وحدها — لا منحَ دورٍ إضافي (إصلاحٌ 2026-09-01).
      const canAccess = isAdmin || Boolean(branchSession?.permissions?.canAddPatients);
      if (!canAccess) return res.status(403).json({ message: "غير مصرح" });

      const patientId = Number(req.params.id);
      const patient = await storage.getPatient(patientId);
      if (!patient) return res.status(404).json({ message: "المريض غير موجود" });

      // Branch isolation for non-admins.
      if (!isAdmin) {
        const accessible: number[] = Array.isArray(branchSession?.accessibleBranches) && branchSession.accessibleBranches.length > 0
          ? branchSession.accessibleBranches
          : (branchSession?.branchId ? [branchSession.branchId] : []);
        if (!(await reachesPatient(req, patient))) {
          return res.status(403).json({ message: "غير مصرح لك بهذا الفرع" });
        }
      }

      // ══ صدقُ القرار (تصحيحٌ معماريّ) ═══════════════════════════════════
      // «إضافة نوع حالة» تفعيلٌ فقط — بلا سلطةٍ مالية أبداً. كلفةٌ أو دفعةٌ
      // موجبة هنا كانتا تفتحان كاتبَ مالٍ مختفياً (كلفةُ المريض + قيدُ كلفة
      // + دفعة) بلا أن يمرّ أحدٌ بمسار الخدمة أو بتسجيل الدفعة. فتُردّان
      // ٤٠٠ **قبل** أيّ لمسٍ لملفّ المريض أو حالته أو زيارته.
      const reqServiceCost = Number(req.body?.serviceCost) || 0;
      const reqPaidNow = Number(req.body?.paidNow) || 0;
      if (reqServiceCost > 0 || reqPaidNow > 0) {
        return res.status(400).json({
          message: "إضافةُ نوع الحالة لا تسجّل كلفة أو دفعة — استخدم مسار الخدمة أو تسجيل الدفعة المالية للتسعير والقبض.",
        });
      }

      const caseType = req.body?.caseType;
      if (!["amputee", "medical_support", "physiotherapy"].includes(caseType)) {
        return res.status(400).json({ message: "نوع الحالة غير صالح" });
      }
      //  **«مفعّلٌ أصلاً» = عَلَمٌ وقسمٌ معاً** (§4.ar البند ٢): عَلَمٌ بلا صفّ حالة — ما كان يتركه «تعديل مريض»
      //  قبل أن يُغلَق ذلك الباب — نصفُ قسم، وهذا البابُ هو ما يُكمله (الحالةُ وعلامتُها وطلبُ المعاينة).
      const flagOn = caseType === "amputee" ? patient.isAmputee
        : caseType === "medical_support" ? patient.isMedicalSupport
        : patient.isPhysiotherapy;
      const caseRowType = caseType === "amputee" ? "prosthetic" : caseType;
      //  **والمغلقُ ليس «مفعّلاً»** (§4.ar البند ٣): الإغلاقُ يُبقي العَلَم، فكان مريضٌ عائد يُردّ «مفعّل أصلاً»
      //  عن قسمٍ مغلق — وهذا البابُ عودةٌ للخدمة، فيفتحه (`addPatientCaseType`) مُدقَّقاً.
      const hasCaseRow = flagOn
        ? ((await db.execute(sql`SELECT 1 FROM patient_cases WHERE patient_id = ${patientId}
             AND case_type = ${caseRowType} AND status = 'active' LIMIT 1`)).rows ?? []).length > 0
        : false;
      const alreadyHas = flagOn && hasCaseRow;
      if (alreadyHas) return res.status(409).json({ message: "هذا النوع مفعّل أصلاً على ملف المريض" });

      // Only allow the type-specific descriptive fields through.
      const allowed = ["amputationSite", "prostheticType", "supportType", "injurySide", "diseaseType", "treatmentType"] as const;
      const fields: any = {};
      for (const f of allowed) {
        if (typeof req.body?.[f] === "string" && req.body[f]) fields[f] = req.body[f];
      }

      // ══ **فتحُ خيطِ أطرافٍ لا يُنتج ملفّاً نصفَ مكتمل** ═════════════════
      //  هذه النقطة كانت ترفع `is_amputee` **بلا موقع بتر** — فيُولَد ملفٌّ
      //  مبتورٌ بلا تعريفِ بتره، ويُترك إكمالُه لتعديلٍ لاحقٍ لا يقع. ثم
      //  يصطدم به الطبيبُ في المعاينة والخبيرُ في القياس.
      //
      //  فالبياناتُ تُجمَع **في المسار نفسه**: تعريفُ البتر منظَّماً،
      //  والمقاساتُ الثلاث إن كانت ناقصةً على الملفّ — تُقبَل هنا وتُكتب مع
      //  فتح الخيط، أو يُردّ الطلبُ بما ينقص.
      //
      //  والمساندُ والعلاجُ الطبيعي لا يُسألان عن بتر إطلاقاً.
      if (caseType === "amputee") {
        const site = typeof fields.amputationSite === "string" ? fields.amputationSite : "";
        const amp = checkAmputationSite(site);
        if (!amp.ok) {
          return res.status(400).json({
            message: `${amp.message} — تعريف البتر يُحدَّد عند فتح حالة الأطراف`,
            missing: amp.missing,
          });
        }
        //  والمقاساتُ تُقبَل هنا لمَن نقصته: الطرفُ يُصنَع عليها.
        const measures: any = {};
        for (const f of ["age", "height", "weight"] as const) {
          if (typeof req.body?.[f] === "string" && req.body[f].trim()) {
            measures[f] = req.body[f].trim();
          }
        }
        const merged = {
          age: measures.age ?? patient.age,
          height: measures.height ?? (patient as any).height,
          weight: measures.weight ?? (patient as any).weight,
          isAmputee: true, amputationSite: site,
        };
        const reqCase = checkRequiredPatientData(merged);
        if (!reqCase.ok) {
          return res.status(400).json({
            message: `${reqCase.message} — تُستكمل عند فتح حالة الأطراف`,
            missing: reqCase.missing,
          });
        }
        Object.assign(fields, measures);
      }

      // Expert assignment is now a SEPARATE step ("تحديد خبير" in the patients
      // registry), so adding a case type never asks for an expert or a delivery
      // date and never creates the work order here. The case is recorded with
      // NO cost — pricing and payment happen through the dedicated service or
      // payment path, never here (the guard above already rejects any attempt
      // to smuggle money through this endpoint). The expert is assigned
      // afterward, and commits to the delivery date only when reaching the
      // mold stage.
      //  **والحالةُ الجديدة في فرع الحركة** (ترحيل ٠٨٠) — فرعُ الموظّف إن
      //  كان يصل الملفّ، وإلّا فرعُ التسجيل. **ويُحسَب مرّةً واحدة**: الحالةُ
      //  وعلامتُها وسطرا التدقيق أدناه كلُّها منه (مراجعةُ Codex على ٤٠٧ —
      //  كان التدقيقُ وحده يكتب فرعَ التسجيل، فيُنسَب فعلُ بغداد إلى ذي قار في
      //  تقارير التدقيق). و`?? patient.branchId` احتياطُ `addPatientCaseType`
      //  نفسُه حرفياً، فلا يختلف السطرُ عن الصفّ الذي يصفه.
      if (await adminBranchChoiceNeeded(req, patient)) {
        return res.status(409).json({ message: ADMIN_BRANCH_CHOICE_ERROR });
      }
      const actingBranchId = await actingBranchFor(req, patient);
      const auditBranchId = actingBranchId ?? patient.branchId;
      const { patient: updated, workOrderId, caseBranchId, caseBranchMoved } = await storage.addPatientCaseType({
        patientId, caseType, fields,
        expertUserId: null, expectedDeliveryDate: null,
        skipWorkOrder: true,
        performedBy: branchSession?.userId ?? null,
        performedByName: branchSession?.displayName ?? null,
        actingBranchId,
      });

      // ── توجيهٌ إلزامي إلى الطبيب (ترحيل ٠٥٥) ────────────────────────
      //  فتحُ خيطِ أطرافٍ أو مساندَ يعني أن المريض صار يحتاج جهازاً من هذا
      //  النوع — ولا جهازَ بلا معاينةٍ كاملة. فالتوجيه جزءٌ من الخدمة لا
      //  زرٌّ يُتذكَّر لاحقاً، **ويشمل المريض القديم**: تصنيفُه يرفع الإلزام
      //  عن الانتظار التلقائي، ولا يمنع طلباً صرّح به الاستقبال.
      //  والعلاج الطبيعي يخرج صامتاً — `reviewServiceOfCaseType` تُرجع null.
      const caseRouting = await routeServiceToDoctorReview(req, {
        patientId, caseType,
        reviewKind: "new_device", requestedPath: "full",
        receptionNote: req.body?.reviewNote ?? null,
        //  **والقسمُ الذي فُتح في فرعه** (§4.gv د) — طلبُه هناك، عند طبيبه.
        operationBranchId: caseBranchMoved ? caseBranchId : null,
      });

      await logAudit({
        entityType: "patient", entityId: patientId, action: "update",
        userId: branchSession?.userId ?? null, userName: branchSession?.displayName ?? null,
        branchId: auditBranchId, ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        notes: `إضافة نوع حالة: ${caseType}${workOrderId ? ` مع أمر تصنيع #${workOrderId}` : ""}`
          + (caseRouting.request ? ` — طلب مراجعة #${caseRouting.request.id} (معاينة كاملة)` : ""),
      });
      if (workOrderId) {
        await logAudit({
          entityType: "prosthetic_work_order", entityId: workOrderId, action: "create",
          userId: branchSession?.userId ?? null, userName: branchSession?.displayName ?? null,
          branchId: auditBranchId, ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
          notes: `أمر تصنيع عند إضافة نوع حالة لمريض موجود #${patientId}`,
        });
      }

      //  **وفرعُ القسم إن وُلد في غير الفرع النشط** (§4.gv د) — تقوله النافذةُ من هنا لا من حسابها.
      const caseBranchName = caseBranchMoved && caseBranchId != null
        ? (((await db.execute(sql`SELECT name FROM branches WHERE id = ${caseBranchId}`)).rows ?? [])[0] as any)?.name ?? null : null;
      res.json({
        success: true, patient: updated, workOrderId,
        reviewRequestId: caseRouting.request?.id ?? null,
        caseBranchId, caseBranchMoved, caseBranchName,
      });
    } catch (err: any) {
      console.error("Error adding case type:", err);
      res.status(500).json({ message: err?.message || "حدث خطأ أثناء إضافة نوع الحالة" });
    }
  });

  // Merges a duplicate patient record into the original (admin only). Used
  // to clean up cases where staff opened a second file for the same person.
  app.post("/api/admin/patients/merge", isAuthenticated, async (req, res) => {
    try {
      const branchSession = (req.session as any).branchSession;
      if (!branchSession?.isAdmin) {
        return res.status(403).json({ message: "غير مصرح — مسؤول النظام فقط" });
      }
      const sourceId = Number(req.body?.sourceId);
      const targetId = Number(req.body?.targetId);
      if (!Number.isFinite(sourceId) || !Number.isFinite(targetId)) {
        return res.status(400).json({ message: "معرّفات غير صالحة" });
      }
      const result = await storage.mergePatients(sourceId, targetId);
      await logAudit({
        entityType: "patient", entityId: targetId, action: "update",
        userId: branchSession?.userId ?? null, userName: branchSession?.displayName ?? null,
        branchId: result.patient.branchId, ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        notes: `دمج الملف المكرّر #${sourceId} في الملف #${targetId} — ${JSON.stringify(result.moved)}`,
      });
      res.json({ success: true, ...result });
    } catch (err: any) {
      console.error("Error merging patients:", err);
      res.status(500).json({ message: err?.message || "حدث خطأ أثناء الدمج" });
    }
  });

  // Visits
  app.post(api.visits.create.path, isAuthenticated, async (req, res) => {
    // `deviceEpisodeId` حقلُ طلبٍ لا يُدرَج كما وصل: يُنزَع، ثم يُعاد بعد
    // التحقّق من أن الجهاز يخصّ هذا المريض وهذه الخدمة.
    const { deviceEpisodeId: requestedVisitEpisode, visitReason, confirmSameDay, ...visitBody } = req.body ?? {};
    const input = api.visits.create.input.parse(visitBody);
    //  **«تدريب على الجهاز»** (§4.aw): زيارةٌ سببُها التدريب — بلا مالٍ ولا طبيب. السببُ يُكتب هنا لا من العميل.
    const isTraining = visitReason === "training";
    if (isTraining) (input as any).details = ATTENDANCE_REASONS.training;

    // ══ صدقُ الإيصال (تصحيحٌ تشغيليّ) ═══════════════════════════════════
    // زيارةٌ عامّة جديدة **لا تعني قبضاً أبداً**. كلفةٌ موجبة هنا كانت
    // كاتبَ مالٍ مختفياً: تزيد كلفةَ المريض وتُنشئ دفعةً وقيداً يومياً بلا
    // أن يمرّ أحدٌ بمسار الخدمة أو بتسجيل الدفعة المالية. فتُردّ **قبل** أيّ
    // شيء آخر — قبل `storage.createVisit`، وقبل توجيه المراجعة الطبية،
    // وقبل أيّ لمسٍ لكلفة المريض أو دفعةٍ أو قيد — لا نصفَ أثر ولا زيارةً
    // تُخلَّف وراء الرفض.
    if (input.cost && input.cost > 0) {
      return res.status(400).json({
        message: "تسجيل الزيارة لا يسجّل كلفة أو دفعة — استخدم مسار الخدمة أو تسجيل الدفعة المالية.",
      });
    }

    const branchSession = (req.session as any).branchSession;
    //  ══ **صلاحيةُ الزرّ نفسِه، وتاريخٌ لا يتجاوز القاعدة** (§4.ar البند ٢٦) ══════════════════════════════════
    //  زرُّ «إضافة زيارة» لا يظهر إلّا بـ`canAddPatients`، والخادمُ لم يكن يفحصها. والتاريخُ كان يقبل أيَّ يوم:
    //  المستقبلُ مرفوضٌ للجميع، وأقدمُ من ٣ أيام للمسؤول العام وحده (قرارُ المالك) — ولحامل `canBackdateVisits` (§4.fr).
    if (!(branchSession?.isAdmin || branchSession?.permissions?.canAddPatients)) {
      return res.status(403).json({ message: "ليس لديك صلاحية إضافة زيارة" });
    }
    {
      const v = checkVisitDate((input as any).customDate, mayBackdateVisits(branchSession));
      if (!v.ok) return res.status(v.status).json({ message: v.message });
    }
    let visitShift = branchSession?.shift;
    if (visitShift !== "morning" && visitShift !== "evening") {
      const now = new Date();
      const baghdadOffset = 3 * 60 * 60 * 1000;
      const baghdadNow = new Date(now.getTime() + baghdadOffset);
      const hour = baghdadNow.getUTCHours();
      if (hour >= 8 && hour <= 15) {
        visitShift = "morning";
      } else if (hour >= 16 && hour <= 21) {
        visitShift = "evening";
      } else {
        visitShift = "morning";
      }
    }
    input.shift = visitShift;

    //  **ولا زيارةَ على ملفٍّ في السلّة** (ترحيل ٠٦٨) — نفسُ حارس الدفعة.
    {
      const live = await storage.getPatient(input.patientId);
      if (!live) {
        const any = await storage.getPatientAnyState(input.patientId);
        return res.status(any ? 409 : 404).json({
          message: any ? PATIENT_IN_TRASH_ERROR : "المريض غير موجود",
        });
      }
      //  ══ **ولا زيارةَ على ملفٍّ لا يصله الموظّف** (إصلاحٌ ٢٠٢٦-٠٩-٢٤) ══════
      //  هذا البابُ لم يكن يفحص الفرعَ إطلاقاً: موظّفُ أيّ فرعٍ يُنشئ زيارةً
      //  على أيّ ملفّ برقمه، فتُنسَب لفرع التسجيل، ثمّ يرفض توجيهُ المراجعة
      //  (زيارةُ جهاز) فيبقى الطلبُ بلا ردٍّ والزيارةُ مكتوبة. **والقاعدةُ
      //  قاعدةُ فتح الملفّ نفسِه**: فرعُ التسجيل أو فرعٌ أُتيح له — **قبل**
      //  أيّ كتابة.
      if (!(await reachesPatient(req, live))) {
        return res.status(403).json({ message: "غير مصرح لك بهذا الفرع" });
      }
      if (await adminBranchChoiceNeeded(req, live)) {
        return res.status(409).json({ message: ADMIN_BRANCH_CHOICE_ERROR });
      }
      //  ══ **والزيارةُ تُنسَب لفرع الحركة** (ترحيل ٠٨٠) ═══════════════════
      //  زيارةُ ذي قار على ملفٍّ مسجَّلٍ في كربلاء تُسجَّل في ذي قار — ولا
      //  زيارةٌ قديمة تتغيّر بحرف.
      (input as any).branchId = (await actingBranchFor(req, live)) ?? live.branchId;
    }

    // Track which system user created this visit (if logged in via system user)
    const sessionUserId = branchSession?.userId;
    if (sessionUserId && typeof sessionUserId === 'number') {
      (input as any).createdBy = sessionUserId;
    }

    // A client-supplied caseId must belong to THIS patient — otherwise drop it
    // and let storage auto-resolve (never trust a foreign case id).
    if ((input as any).caseId != null) {
      const [ownCase] = await db.select({ id: patientCases.id }).from(patientCases)
        .where(and(eq(patientCases.id, Number((input as any).caseId)), eq(patientCases.patientId, input.patientId)));
      if (!ownCase) (input as any).caseId = null;
    }

    // ══ أيّ جهازٍ تخصّ هذه الزيارة؟ ═════════════════════════════════════
    // اختياريّ عمداً: أكثر الزيارات عامّة، والموظّف يحدّد الجهاز حين يعنيه.
    // لكن ما يُحدَّد يُتحقَّق منه — زيارةٌ معلّقة على جهاز مريضٍ آخر تفسد
    // تاريخ الجهازين معاً.
    if (requestedVisitEpisode != null && requestedVisitEpisode !== "") {
      const wantId = Number(requestedVisitEpisode);
      if (!Number.isFinite(wantId) || wantId <= 0) {
        return res.status(400).json({ message: "معرّف جهاز غير صالح" });
      }
      const svc = deviceServiceOfCaseType((input as any).treatmentType)
        ?? await deviceServiceOfCaseId((input as any).caseId, input.patientId);
      if (!svc) {
        return res.status(400).json({ message: "لا يمكن تحديد جهاز لزيارة ليست على حالة أطراف أو مساند" });
      }
      const check = await verifyEpisodeBelongs(
        input.patientId, wantId, svc,
        ["awaiting_exam", "examined", "in_manufacturing", "delivered"],
      );
      if (!check.ok) return res.status(400).json({ message: check.reason });
      (input as any).deviceEpisodeId = wantId;
    }
    // لا اختيار ⟶ NULL: زيارةٌ عامّة أو جهازٌ قديم غير مسجَّل.

    //  §4.hr — **جلسةٌ ثانية من النوع نفسِه للمريض في يومها** (قرارُ سليم): تنبيهٌ يؤكّده الموظّف لا منع — ٤٠٩ حتى `confirmSameDay`.
    //  ويومُها يومُ الزيارة (تاريخُها المختار وإلّا اليوم)، وزيارةُ التدريب أو الجهاز ليست جلسة.
    //  والفحصُ والكتابةُ تحت قفل المريض في معاملةٍ واحدة (مراجعةُ Codex على #824) — فطلبان متزامنان لا يمرّان معاً بلا سؤال.
    //  §4.iv التكملة ٢ — **وجلسةُ العلاج الطبيعي لا تُسجَّل والمعاينةُ النافذة يومَها فيها علامةٌ طارئة «نعم»** (واقعةُ WB-03323):
    //  إحالةٌ لا علاج — القاعدةُ قاعدةُ الخطّة (`assertNoEmergencyRedFlagTx`) بيوم الزيارة، في المعاملة نفسِها قبل الكتابة.
    //  والاستشارةُ وزيارةُ التدريب وزيارةُ الجهاز وسجلُّ الشراء خارجها — فطلبُ المعاينة الجديدة التي ترفع العلامة يبقى ممكناً.
    let visit: Awaited<ReturnType<typeof storage.createVisit>>;
    //  والفحصُ من النوع المحفوظ وحده (مراجعةُ التحقّق): لا «تدريب» ولا جهازٌ ولا تفاصيلُ يرسلها الطلبُ تُعفي نوعَ علاجٍ طبيعيّ — الواجهةُ لا ترسل
    //  نوعاً مع التدريب أو الجهاز، و«خدمة جديدة» لا تمرّ من هنا (تكتبها `new_service` وحدها).
    const physioSession = isSameDaySessionType((input as any).treatmentType);
    const sameDayGuard = !isTraining && (input as any).deviceEpisodeId == null && isSameDaySessionType((input as any).treatmentType);
    if (sameDayGuard || physioSession) {
      const day = (input as any).customDate || baghdadTodayYmd();
      let r: { existing: Awaited<ReturnType<typeof findSameDaySession>>; visit: Awaited<ReturnType<typeof storage.createVisit>> | null };
      try {
        r = await db.transaction(async (tx) => {
          await lockSameDayTx(tx, input.patientId);
          if (physioSession) await assertNoEmergencyForPhysioVisitTx(tx, input.patientId, { treatmentType: (input as any).treatmentType, details: null }, day);
          if (sameDayGuard && confirmSameDay !== true) {
            const existing = await findSameDaySession(tx, { patientId: input.patientId, treatmentType: (input as any).treatmentType, day });
            if (existing) return { existing, visit: null };
          }
          return { existing: null, visit: await storage.createVisit(input, tx) };
        });
      } catch (e: any) {
        if (e instanceof PlanError) return res.status(e.status).json({ message: e.message, code: e.code ?? null, ...(e.extra ?? {}) });
        throw e;
      }
      if (r.existing) {
        return res.status(409).json({ message: sameDaySameTypeText(r.existing.treatmentType, day, baghdadTodayYmd()), code: SAME_DAY_SAME_TYPE, existing: r.existing, day });
      }
      visit = r.visit!;
    } else {
      visit = await storage.createVisit(input);
    }

    // ── توجيهُ زيارةِ الجهاز إلى الطبيب (ترحيل ٠٥٥) ────────────────────
    //  زيارةُ أطرافٍ أو مساندَ — تعديلاً كانت أو متابعةً — قرارٌ سريريٌّ
    //  محتمل، فتذهب إلى الطبيب بتصنيف الاستقبال. **والعلاج الطبيعي لا
    //  يمرّ من هنا إطلاقاً**: الخيط يُقرأ من `case_id` الذي حسمته
    //  `createVisit`، فزيارةُ علاجٍ طبيعي تُرجع `null` وتخرج صامتة.
    //
    //  والقراءة **بعد** الإنشاء لا قبله: `createVisit` هي التي تحسم الخيط
    //  حين لا يرسله العميل، فقراءةُ الدخل وحده كانت ستُخطئ نصف الزيارات.
    const visitService = deviceServiceOfCaseType((input as any).treatmentType)
      ?? await deviceServiceOfCaseId(visit.caseId, visit.patientId);
    let visitRouting: { created: boolean; request: { id: number } | null } = { created: false, request: null };
    if (visitService && !isTraining) {
      const cls = classifyFromBody(req.body, "follow_up");
      visitRouting = await routeServiceToDoctorReview(req, {
        patientId: visit.patientId, caseType: visitService,
        reviewKind: cls.reviewKind, requestedPath: cls.requestedPath,
        receptionNote: cls.receptionNote ?? (input as any).notes ?? null,
        visitId: visit.id,
        deviceEpisodeId: (visit as any).deviceEpisodeId ?? null,
      });
    }

    // Audit log so visit creation counts on the employee accuracy
    // panel — receptionists do most of these.
    await logAudit({
      entityType: "visit",
      entityId: visit.id,
      action: "create",
      userId: sessionUserId ?? null,
      userName: branchSession?.displayName ?? null,
      branchId: visit.branchId,
      ipAddress: req.ip ?? null,
      userAgent: req.get("user-agent") ?? null,
      notes: visitRouting.request ? `طلب مراجعة #${visitRouting.request.id}` : undefined,
    });

    // لا كاتبَ ماليٍّ تلقائياً هنا — الحارسُ أعلاه يرفض أيّ كلفةٍ موجبة قبل
    // أن تصل هذه النقطة، فكلفةُ الزيارة هنا صفرٌ أو فارغة دائماً. وزيارةٌ
    // مدفوعةٌ تاريخية (قبل هذا التصحيح) تبقى مقروءةً بدفعتها المرتبطة كما
    // هي — **لا لأن PATCH/DELETE يخدمانها كما كانا**، بل لأن تحكّم تصحيح
    // الدفعات (2026-08-29، القسم أ) فصل الزيارةَ عن المال كلّياً: لا PATCH
    // ولا DELETE على الزيارة يُلمسان الكلفةَ أو الدفعةَ بعد اليوم، لأيّ
    // زيارة — تاريخيةً كانت أو حديثة.
    res.status(201).json(visit);
  });

  // Move a visit to another of the SAME patient's cases — the human corrector
  // for historically mis-attributed rows (old physio visits stamped onto the
  // prosthetic case by migration 019's primary-first catch-all, and device
  // visits typed as physio because the visit form used to force a physio
  // treatment type). Admin / branch manager / canEditVisits, branch-scoped.
  app.patch("/api/visits/:id/case", isAuthenticated, async (req, res) => {
    const branchSession = (req.session as any).branchSession;
    //  `canEditVisits` وحدها — مطابقةً لـ`PATCH /api/visits/:id` المجاورة
    //  التي لم تحمل يوماً منحَ دورٍ إضافياً (إصلاحٌ 2026-09-01).
    const canEdit = branchSession?.isAdmin || Boolean(branchSession?.permissions?.canEditVisits);
    if (!canEdit) return res.status(403).json({ message: "ليس لديك صلاحية تعديل الزيارات" });

    const id = Number(req.params.id);
    const [existing] = await db.select().from(visits)
      .where(and(eq(visits.id, id), isNull(visits.deletedAt)));
    if (!existing) return res.status(404).json({ message: "الزيارة غير موجودة" });
    const allowedMv = accessibleBranchesFor(req);
    if (allowedMv !== null && !allowedMv.includes(existing.branchId)) {
      return res.status(403).json({ message: "لا يمكنك تعديل زيارة من فرع آخر" });
    }
    const caseId = Number(req.body?.caseId);
    const [target] = await db.select().from(patientCases)
      .where(and(eq(patientCases.id, caseId), eq(patientCases.patientId, existing.patientId)));
    if (!target) return res.status(400).json({ message: "الحالة غير موجودة لهذا المريض" });

    const [updated] = await db.update(visits).set({ caseId }).where(eq(visits.id, id)).returning();
    await logAudit({
      entityType: "visit", entityId: id, action: "update",
      userId: branchSession?.userId ?? null, userName: branchSession?.displayName ?? null,
      branchId: existing.branchId, ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
      notes: `نقل الزيارة إلى حالة ${target.caseType} (#${caseId})`,
    });
    res.json(updated);
  });

  // Update visit (admin only — visits are financial records that trigger
  // revenue journal entries, so editing must be restricted)
  app.patch("/api/visits/:id", isAuthenticated, async (req, res) => {
    const branchSession = (req.session as any).branchSession;
    const canEdit =
      branchSession?.isAdmin ||
      Boolean(branchSession?.permissions?.canEditVisits);
    if (!canEdit) {
      return res.status(403).json({ message: "ليس لديك صلاحية تعديل الزيارات" });
    }

    const id = Number(req.params.id);
    const [existing] = await db.select().from(visits)
      .where(and(eq(visits.id, id), isNull(visits.deletedAt)));
    if (!existing) return res.status(404).json({ message: "الزيارة غير موجودة" });

    const allowed = accessibleBranchesFor(req);
    if (allowed !== null && !allowed.includes(existing.branchId)) {
      return res.status(403).json({ message: "لا يمكنك تعديل زيارة من فرع آخر" });
    }
    const { details, notes, treatmentType, sessionCount, cost, customDate } = req.body;
    //  **وتعديلُ التاريخ بالقاعدة نفسِها** (§4.ar البند ٢٦): لا مستقبل، وأقدمُ من ٣ أيام للمسؤول العام وحده ولحامل `canBackdateVisits` (§4.fr).
    //  **وحين يتغيّر التاريخُ فعلاً فقط** (واقعةُ المالك ٢٠٢٦-٠٩-٣٠، حيدر حسون): نافذةُ «تحرير
    //  الزيارة» ترسل التاريخَ دائماً، فكان تغييرُ «نوع العلاج» وحده على زيارةٍ عمرُها ٤ أيام يُردّ
    //  «من صلاحية المسؤول العام» — والتاريخُ لم يُمَسّ. فالتاريخُ نفسُه (بيومه في بغداد) ليس تعديلاً:
    //  لا يُفحَص ولا يُعاد كتابتُه (فلا تتغيّر ساعةُ الزيارة بحفظٍ لم يلمسها).
    const existingYmd = existing.visitDate
      ? baghdadTodayYmd(new Date(existing.visitDate))
      : null;
    const dateChanged = customDate !== undefined && customDate !== null && customDate !== ""
      && String(customDate) !== existingYmd;
    if (dateChanged) {
      const v = checkVisitDate(String(customDate), mayBackdateVisits(branchSession));
      if (!v.ok) return res.status(v.status).json({ message: v.message });
    }

    // ══ الكلفةُ غير قابلةٍ للتغيير من محرّر الزيارة (تحكّمُ تصحيح الدفعات،
    // القسم أ، 2026-08-29) ═══════════════════════════════════════════════
    // الزيارةُ سجلٌّ تشغيليّ، والمالُ محميٌّ بعد حفظه — فمحاولةُ تغيير
    // الكلفة تُرَدّ **قبل أيّ كتابة**. إعادةُ إرسال القيمة نفسِها (كما تفعل
    // نافذةُ التعديل دائماً — الحقلُ فيها معطَّلٌ للقراءة فقط) ليست محاولةَ
    // تغييرٍ، فتمرّ بصمت.
    if (cost !== undefined && Number(cost) !== (existing.cost || 0)) {
      return res.status(400).json({
        message: "لا يمكن تغيير كلفة الزيارة من هنا — الكلفة محفوظةٌ عند التسجيل ولا تُعدَّل بعده",
      });
    }

    // ══ زيارةٌ مرتبطةٌ بجهاز لا يُنقَل وسمُها إلى خدمةٍ أخرى ═══════════════
    // الرابط يسمّي جهازاً على خيطٍ من نوعٍ بعينه. فإعادة وسم الزيارة إلى
    // خدمةٍ أخرى تترك الرابط معلّقاً على جهازٍ من نوعٍ مختلف. يُردّ قبل أي
    // كتابة، ولا يُمسَح الرابط ولا يُنقَل تلقائياً.
    if (existing.deviceEpisodeId != null && treatmentType !== undefined) {
      const nextSvc = deviceServiceOfCaseType(treatmentType);
      const currentSvc = deviceServiceOfCaseType(existing.treatmentType);
      if (nextSvc !== currentSvc) {
        return res.status(409).json({
          message: "هذه الزيارة مرتبطة بجهاز محدَّد — لا يمكن تغيير نوعها إلى خدمة أخرى",
        });
      }
    }

    //  §4.iv التكملة ٢ — **ولا تعديلٌ يصنع جلسةَ علاجٍ طبيعيّ في يومٍ معاينتُه النافذةُ طارئة**: زيارةٌ تصير جلسةً (نوعُها أو تفاصيلُها)
    //  أو جلسةٌ يُنقل تاريخُها — تُفحص بيومها الجديد. وتعديلُ الملاحظة أو النوع بين جلستين في يومها كما هو لا يُفحص (الجلسةُ مكتوبةٌ قبلُ).
    {
      const nextVisit = { treatmentType: treatmentType !== undefined ? treatmentType : existing.treatmentType,
        details: details !== undefined ? details : existing.details };
      const nowSession = existing.deviceEpisodeId == null && isPhysioSessionVisit(nextVisit);
      const wasSession = existing.deviceEpisodeId == null && isPhysioSessionVisit(existing);
      if (nowSession && (!wasSession || dateChanged)) {
        const day = dateChanged ? String(customDate) : (existingYmd ?? baghdadTodayYmd());
        try { await assertNoEmergencyForPhysioVisitTx(db, existing.patientId, nextVisit, day); }
        catch (e: any) {
          if (e instanceof PlanError) return res.status(e.status).json({ message: e.message, code: e.code ?? null, ...(e.extra ?? {}) });
          throw e;
        }
      }
    }

    // لا `cost` هنا إطلاقاً — الحارسُ أعلاه ضمن أنّ ما وصل (إن وصل) يطابق
    // المخزَّن، فتجاهُله كلّياً يعادل تمريره بلا تغيير.
    const updateData: any = { details, notes, treatmentType, sessionCount };

    if (dateChanged) {
      const baghdadOffset = 3 * 60 * 60 * 1000;
      const nowBaghdad = new Date(Date.now() + baghdadOffset);
      const currentHours = nowBaghdad.getUTCHours();
      const currentMinutes = nowBaghdad.getUTCMinutes();
      const currentSeconds = nowBaghdad.getUTCSeconds();
      const [year, month, day] = customDate.split('-').map(Number);
      const backdatedBaghdad = new Date(Date.UTC(year, month - 1, day, currentHours, currentMinutes, currentSeconds));
      updateData.visitDate = new Date(backdatedBaghdad.getTime() - baghdadOffset);
    }

    const updated = await storage.updateVisit(id, updateData);

    // ══ ولا كاتبَ مالياً بعد اليوم ═══════════════════════════════════════
    // لا `patients.totalCost` يتحرّك، ولا دفعةٌ تُحدَّث أو تُحذف، ولا قيدٌ
    // يُعكَس أو يُعاد بناؤه من هنا — «تحكّمُ تصحيح الدفعات» (القسم أ) فصل
    // الزيارةَ عن المال كلّياً. تصحيحُ مبلغٍ حقيقيّ يمرّ الآن من
    // `PATCH /api/payments/:id` وحدها، بمسارها المحمي الموثَّق.
    await logAudit({
      entityType: "visit",
      entityId: id,
      action: "update",
      userId: branchSession?.userId ?? null,
      userName: branchSession?.displayName ?? null,
      branchId: existing.branchId,
      oldValues: existing,
      newValues: updated,
      ipAddress: req.ip ?? null,
      userAgent: req.get("user-agent") ?? null,
    });

    res.json(updated);
  });

  // Delete visit — admin, branch_manager, or any user the admin
  // explicitly granted canDeleteVisits.
  app.delete("/api/visits/:id", isAuthenticated, async (req, res) => {
    const branchSession = (req.session as any).branchSession;
    const canDelete =
      branchSession?.isAdmin ||
      Boolean(branchSession?.permissions?.canDeleteVisits);
    if (!canDelete) {
      return res.status(403).json({ message: "ليس لديك صلاحية حذف الزيارات" });
    }

    const id = Number(req.params.id);
    const [existing] = await db.select().from(visits)
      .where(and(eq(visits.id, id), isNull(visits.deletedAt)));
    if (!existing) return res.status(404).json({ message: "الزيارة غير موجودة" });

    const allowed = accessibleBranchesFor(req);
    if (allowed !== null && !allowed.includes(existing.branchId)) {
      return res.status(403).json({ message: "لا يمكنك حذف زيارة من فرع آخر" });
    }

    await storage.deleteVisit(id);

    // ══ حذفٌ عمليّ صرف — لا أثرَ مالياً إطلاقاً (تحكّمُ تصحيح الدفعات،
    // القسم أ، 2026-08-29 — يُلغي ويستبدل «حذف كل شيء» 2026-07-29) ═══════
    // الزيارةُ تختفي من السجلّ التشغيليّ فقط: لا `patients.totalCost`
    // يتحرّك، ولا `cost_entries` يُمسّ، ولا دفعةٌ تُبحَث أو تُحدَّث أو
    // تُحذف، ولا قيدٌ يُعكَس — لزيارةٍ حديثةٍ بكلفة صفر أو لزيارةٍ تاريخية
    // بكلفةٍ موجبة ودفعةٍ مرتبطة سواء. الحذفُ العمليّ لا يحمل سلطةً على
    // الحقيقة المالية المحفوظة بعد اليوم؛ تصحيحُ دفعةٍ حقيقية له بابُه
    // الوحيد الآن: `PATCH`/`DELETE /api/payments/:id` المحميّان.
    await logAudit({
      entityType: "visit",
      entityId: id,
      action: "delete",
      userId: branchSession?.userId ?? null,
      userName: branchSession?.displayName ?? null,
      branchId: existing.branchId,
      oldValues: existing,
      ipAddress: req.ip ?? null,
      userAgent: req.get("user-agent") ?? null,
      notes: "حذفٌ عمليّ للزيارة — السجلّاتُ الماليةُ (الكلفة والدفعات المرتبطة) محفوظةٌ بلا أيّ تغيير",
    });

    res.json({ ok: true });
  });

  // Payments
  //  ══ «إعادة جلسات الدفعة المحذوفة» (§4.jx) — ما تعرضه نافذةُ الدفعة لقسم العلاج الطبيعيّ ═══════════════════════
  //  بوّابةُ «تسجيل دفعة» نفسُها (`canAddPayments`) ووصولُ الملفّ؛ والقسمُ قسمُ المريض.
  app.get("/api/patients/:id/restorable-deleted-sessions", isAuthenticated, async (req, res) => {
    const id = Number(req.params.id);
    const caseId = Number(req.query.caseId);
    if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(caseId) || caseId <= 0) {
      return res.status(400).json({ message: "طلب غير صالح" });
    }
    const s = (req.session as any).branchSession;
    if (!(s?.isAdmin || s?.permissions?.canAddPayments === true)) return res.status(403).json({ message: "غير مصرح" });
    const patient = await storage.getPatient(id);
    if (!patient || !(await reachesPatient(req, patient))) return res.status(404).json({ message: "المريض غير موجود" });
    const physio = (await storage.getCasesByPatientId(id)).find((c: any) => c.id === caseId && c.caseType === "physiotherapy");
    if (!physio) return res.json([]);
    try {
      return res.json(await listRestorableDeletedSessions(id, caseId));
    } catch (err) {
      console.error("[payments] تعذّرت قراءةُ الدفعات المحذوفة:", err);
      return res.json([]);
    }
  });

  app.post(api.payments.create.path, isAuthenticated, async (req, res) => {
    // ══ حقولٌ للطلب لا للجدول ═══════════════════════════════════════════
    // تُنزَع قبل التحقّق والإدراج: `deviceEpisodeId` **لا يُقبل من العميل
    // إطلاقاً** — يُحلّ في الخادم بعد التحقّق، وإلّا صار بالإمكان تعليق
    // مالٍ على جهاز مريضٍ آخر بطلبٍ مصنوع يدوياً.
    const {
      treatmentEntries,
      deviceEpisodeId: requestedEpisodeId,
      unallocatedDeviceBalance,
      //  «هذا المريض أقساط» (§4.ea) — خطّةٌ تُفتح في معاملة الدفعة نفسِها، فلا تبقى دفعةٌ بلا خطّتها ولا خطّةٌ بلا دفعتها.
      installmentPlan: rawInstallmentPlan,
      //  «سداد من المتبقي» (`shared/payment_settle.ts`) — قسمُ العلاج الطبيعيّ الذي يُطرح المبلغُ من دينه، بلا جلسات.
      settleCaseId: rawSettleCaseId,
      //  «إعادة جلسات الدفعة المحذوفة» (§4.jx) — مع `settleCaseId` وحده؛ النوعُ والعددُ من لقطة الحذف في الخادم.
      restoresPaymentId: rawRestoresPaymentId,
    } = req.body ?? {};
    const input = api.payments.create.input.parse(paymentRowBody(req.body));
    let installmentInput: InstallmentInput | null = null;
    if (rawInstallmentPlan) {
      const parsedPlan = parseInstallmentInput(rawInstallmentPlan, baghdadTodayYmd());
      if (!parsedPlan.ok) return res.status(400).json({ message: parsedPlan.error });
      installmentInput = parsedPlan.value as InstallmentInput;
    }
    
    //  **الجلسةُ المجّانية خصمٌ كامل ⟵ مفتاحُ «اعتماد الخصم»، لا دورُ «مدير فرع»**
    //  (قرارُ المالك ٢٠٢٦-٠٩-٣٠، تدقيقُ لوحة الصلاحيات): «إن كان الزرّ مطفأً على أيٍّ كان
    //  — مدير أو موظّف — فلا يتمكّن؛ وإن كان مفعّلاً فيتمكّن». والمسؤولُ العامّ وحده فوقه.
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const mayGrantFree = isAdmin || branchSession?.permissions?.canApproveDiscount === true;
    const isFreeSessions = mayGrantFree ? (req.body.isFreeSessions || false) : false;
    //  ══ **والنافذةُ تؤشّر «مجاني» لكلّ بند، لا علماً علوياً** ════════════
    //  (إصلاحُ ٢٠٢٦-٠٩-٢١.) `PaymentModal` يبني البندَ المُهدى بـ`isFree`
    //  عليه هو ويرسل `treatmentEntries` بلا `isFreeSessions` علويّ — فالبندُ
    //  كان يصل بكلفةِ صفرٍ وعلمٍ علويٍّ مُطفأ، **فتتخطّاه حلقةُ الإدراج
    //  ولا يُسجَّل شيءٌ إطلاقاً** والردُّ ٢٠١. مُثبَتٌ حيّاً قبل الإصلاح.
    //
    //  والعلمُ العلويُّ يبقى مقبولاً (مُنادٍ آخر أو عميلٌ سابق) فيُعمَّم على
    //  البنود كلِّها. **ونفسُ بوّابة الصلاحية للاثنين**: مَن لا يملك المنحَ
    //  المجّانيّ لا يصنعه من بابٍ خلفيّ، ويبقى بندُه بكلفته كما وصل.
    const entryIsFree = (e: any) => mayGrantFree && (e?.isFree === true || isFreeSessions);
    //  **ولا هديةَ تسقط بصمت** (§4.ht): بندٌ «مهدى» ممّن لا يملك «اعتماد الخصم» كان يُتخطّى ويُردّ ٢٠١ — فيظنّ الموظّفُ أنّ جلساتِ
    //  الهدية سُجّلت وهي لم تُسجَّل. فالطلبُ كلُّه يُردّ بسببه.
    if (!mayGrantFree && Array.isArray(treatmentEntries) && treatmentEntries.some((e: any) => e?.isFree === true)) {
      return res.status(403).json({ message: "الجلسات المهداة تحتاج صلاحية «اعتماد الخصم» — اطلبها من المسؤول" });
    }

    // ══ **مَن يملك كتابة دفعة أصلاً؟** ═══════════════════════════════════
    // `isAuthenticated` وحدها تتحقّق من وجود جلسة، لا من الصلاحية — أيّ
    // حسابٍ مسجَّل الدخول كان يستطيع فتح هذه النقطة مباشرةً (تجاوز زرّ
    // الواجهة المخفيّ) ولو لم يحمل `canAddPayments` على صفّه. نفسُ بوّابة
    // `/api/patients/:id/new-service` حرفياً — لا صلاحية محاسبةٍ أوسع
    // (`canManageAccounting`) تُشترَط هنا، وهذه صلاحيةُ الإضافة وحدها.
    //
    // **ولا منحَ دورٍ إضافي بعد اليوم** (إصلاحٌ 2026-09-01): `canAddPayments`
    // وحدها تفتح بابَ الإضافة، والمنحُ المجّانيّ فوق بمفتاحه هو.
    const canAddPaymentPermission =
      isAdmin || branchSession?.permissions?.canAddPayments === true;
    if (!canAddPaymentPermission) {
      return res.status(403).json({ message: "ليس لديك صلاحية لإضافة دفعات" });
    }

    //  **ولا دفعةَ على ملفٍّ في السلّة** (ترحيل ٠٦٨): الحارسُ صريحٌ لا
    //  مشتقٌّ من فحص «المتبقّي» أدناه — ذاك يتخطّى الملفَّ الغائب بصمت،
    //  فكانت الدفعةُ تُسجَّل على محذوفٍ ولا يراها أحد.
    const livePatient = await storage.getPatient(input.patientId);
    if (!livePatient) {
      const any = await storage.getPatientAnyState(input.patientId);
      return res.status(any ? 409 : 404).json({
        message: any ? PATIENT_IN_TRASH_ERROR : "المريض غير موجود",
      });
    }

    // ══ **نطاقُ الفرع من صفّ المريض المقفول لا من جسم الطلب** ═══════════
    // `input.branchId` قيمةٌ يرسلها العميل، ولا سلطة لها وحدها: طلبٌ
    // مصنوعٌ يدوياً كان يستطيع أن يسجّل دفعةً على فرعٍ لا يصل إليه صاحبُه.
    // الفرعُ الحقيقيّ هو فرعُ المريض نفسه — نفسُ نمط `/new-service`
    // (`accessibleBranchesFor`)، فلا تُخترَع سياسةُ فروعٍ ثانية.
    const allowedBranchesForPayment = accessibleBranchesFor(req);
    if (!(await reachesPatient(req, livePatient))) {
      return res.status(403).json({ message: "غير مصرح لك بهذا الفرع" });
    }
    if (await adminBranchChoiceNeeded(req, livePatient)) {
      return res.status(409).json({ message: ADMIN_BRANCH_CHOICE_ERROR });
    }
    //  والصفُّ يُكتب **بفرع الحركة** — لا بما أرسله العميل، ولا بفرع
    //  التسجيل حين يكون الموظّفُ في فرعٍ آخر أُتيح له الملفّ (ترحيل ٠٨٠).
    //  فدفعةُ ذي قار تُقيَّد في ذي قار، وحسابُ كربلاء لا يتغيّر بحرف.
    input.branchId = (await actingBranchFor(req, livePatient)) ?? livePatient.branchId;

    //  ══ **«سداد من المتبقي» — مبلغٌ يكتبه الموظّف ويُطرح من دين القسم** (طلبُ المالك ٢٠٢٦-١١-٣٠) ══════════════════════
    //  لا نوعَ جلسة ولا عدد ولا سعرٌ محسوب: الوسمُ «علاج طبيعي» والقسمُ هو المختار نفسُه، **والمبلغُ لا يتجاوز المتبقي** —
    //  يُقرأ ويُقارَن تحت قفل صفّ المريض (القفلُ نفسُه الذي تأخذه الدفعاتُ والهدايا) فدفعتان متزامنتان لا تتجاوزانه معاً.
    if (rawSettleCaseId !== undefined && rawSettleCaseId !== null && rawSettleCaseId !== "") {
      const settleCaseId = Number(rawSettleCaseId);
      if (!Number.isInteger(settleCaseId) || settleCaseId <= 0) return res.status(400).json({ message: "القسم غير صالح" });
      if (Array.isArray(treatmentEntries) && treatmentEntries.length > 0) {
        return res.status(400).json({ message: "السداد من المتبقي بلا جلسات — سجّل شراء الجلسات في دفعةٍ مستقلّة" });
      }
      if (req.body?.isFreeSessions === true) return res.status(400).json({ message: "السداد من المتبقي لا يكون مجّانياً" });
      const settleCase = (await storage.getCasesByPatientId(input.patientId)).find((c: any) => c.id === settleCaseId);
      if (!settleCase || (settleCase as any).caseType !== "physiotherapy") {
        return res.status(400).json({ message: "لا يوجد قسم علاج طبيعي بهذا الرقم على ملفّ هذا المريض" });
      }
      const amount = Number((req.body as any)?.amount);
      const restoresPaymentId = rawRestoresPaymentId === undefined || rawRestoresPaymentId === null || rawRestoresPaymentId === ""
        ? null : Number(rawRestoresPaymentId);
      if (restoresPaymentId !== null && (!Number.isInteger(restoresPaymentId) || restoresPaymentId <= 0)) {
        return res.status(400).json({ message: "الدفعة المحذوفة غير صالحة" });
      }
      let restored: RestorableDeletedPayment | null = null;
      const sUserId = branchSession?.userId ?? null;
      const sUserName = branchSession?.displayName ?? null;
      let settleInstallment: { id: number; caseId: number; totalAmount: number } | null = null;
      let payment: any;
      try {
        payment = await db.transaction(async (tx) => {
          await storage.lockPatientPlanRowTx(tx, Number(input.patientId));
          const r = await tx.execute(sql`
            SELECT pc.cost,
                   COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.case_id = pc.id), 0) AS paid
              FROM patient_cases pc WHERE pc.id = ${settleCaseId} AND pc.patient_id = ${input.patientId}`);
          const row = r.rows[0] as any;
          const remaining = caseRemaining(row?.cost, row?.paid);
          const err = settleAmountError(amount, remaining, formatNumber);
          if (err) throw new InstallmentError(400, err);
          //  «إعادة جلسات الدفعة المحذوفة» (§4.jx): تحت قفل المريض — المحذوفةُ ما زالت بلا إعادة، ونوعُها وعددُها من لقطة حذفها.
          if (restoresPaymentId !== null) {
            const list = await listRestorableDeletedSessions(Number(input.patientId), settleCaseId, tx);
            restored = list.find((x) => x.paymentId === restoresPaymentId) ?? null;
            if (!restored) throw new InstallmentError(409, RESTORE_NOT_AVAILABLE_ERROR);
          }
          const p = await storage.createPayment({
            ...input,
            amount,
            paymentTreatmentType: restored ? restored.treatmentType : SETTLE_PHYSIO_TAG,
            sessionCount: restored ? restored.sessionCount : null,
            isFreeSessions: false,
            caseId: settleCaseId,
            ...(restored ? { restoresPaymentId: restored.paymentId } : {}),
          } as any, tx);
          if (installmentInput) {
            settleInstallment = await createPlanFromPaymentsTx(tx, [p], installmentInput, { userId: sUserId, userName: sUserName });
          }
          return p;
        });
      } catch (err: any) {
        if (err instanceof InstallmentError) return res.status(err.status).json({ message: err.message });
        //  طلبان متزامنان لإعادة الجلسات نفسِها: الفهرسُ الفريد يردّ الثاني.
        if (err?.code === "23505" && String(err?.constraint ?? "").includes("restores_payment_id")) {
          return res.status(409).json({ message: RESTORE_NOT_AVAILABLE_ERROR });
        }
        console.error("[payments] فشلٌ غيرُ متوقَّع في السداد من المتبقي:", err);
        return res.status(500).json({ message: "تعذّر تسجيل الدفعة — لم يُحفَظ شيء. أعد المحاولة، وإن تكرّر فأبلغ المسؤول." });
      }
      try {
        await createJournalForPayment(payment, sUserId);
        await logAudit({
          entityType: "payment", entityId: payment.id, action: "create", userId: sUserId, userName: sUserName,
          branchId: payment.branchId, newValues: { ...payment, settleFromRemaining: true, ...(restored ? { restoredDeletedPayment: restored } : {}) },
          ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        });
        if (settleInstallment) {
          await logAudit({
            entityType: "installment_plan", entityId: (settleInstallment as any).id, action: "create", userId: sUserId, userName: sUserName,
            branchId: input.branchId, newValues: { ...(settleInstallment as any), ...installmentInput },
            ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
          });
        }
      } catch (err) {
        console.error("[payments] السداد من المتبقي محفوظ وتعذّر قيدُه:", err);
        return res.status(500).json({ message: "سُجِّلت الدفعة، لكن تعذّر إكمال قيدها المحاسبي. لا تُعِد التسجيل — أبلغ المسؤول." });
      }
      return res.status(201).json({ ...payment, installmentPlanId: (settleInstallment as any)?.id ?? null });
    }

    // Check if patient has remaining balance before accepting payment (skip for free sessions)
    //  **والمجّانيُّ بالبنود يتخطّاه أيضاً**: حمولةٌ كلُّ بنودها مُهداة لا
    //  تقبض ديناراً، فحارسُ «لا متبقّي» لا موضوعَ له فيها — وكان يردّها ٤٠٠
    //  لصاحب ملفٍّ سُدِّد بالكامل، فيتعذّر منحُه هديّةً أصلاً.
    //  **والمبلغُ العلويُّ يبقى محسوباً** (تصحيحُ مراجعةٍ لاحقة): أنواعُ
    //  الطرف/المسند تصل ببنودٍ كلفتُها صفرٌ ومبلغٍ يدويٍّ في الأعلى — وهي
    //  الحالةُ التي تخدمها «شبكةُ الأمان» أدناه بإنشاء دفعةٍ واحدة به. فجمعُ
    //  كلف البنود وحدَه كان يُخرج صفراً فيتخطّى الحارس، ثمّ تُدرَج الدفعةُ
    //  الموجبة على ملفٍّ سُدِّد بالكامل. فالقاعدةُ: **يُتخطّى الحارسُ حين
    //  لا يُقبَض دينارٌ أصلاً — أي حين تكون البنودُ كلُّها مُهداة.**
    const entriesArr = Array.isArray(treatmentEntries) ? treatmentEntries : [];
    const allEntriesFree = entriesArr.length > 0 && entriesArr.every((e: any) => entryIsFree(e));
    const payableTotal = allEntriesFree
      ? 0
      : Math.max(
        entriesArr.reduce((sum: number, e: any) => sum + (entryIsFree(e) ? 0 : Math.max(0, Number(e?.cost) || 0)), 0),
        Math.max(0, Number((req.body as any)?.amount) || 0),
      );
    if (!isFreeSessions && payableTotal > 0) {
      const patient = await storage.getPatient(input.patientId);
      if (patient) {
        const payments = await storage.getPaymentsByPatientId(input.patientId);
        const totalPaid = payments.reduce((sum: number, p: any) => sum + (p.amount || 0), 0);
        const remaining = (patient.totalCost || 0) - totalPaid;
        if (remaining <= 0) {
          return res.status(400).json({ message: "لا يمكن تسجيل دفعة جديدة لعدم وجود مبلغ متبقي. الرجاء إضافة خدمة جديدة أولاً." });
        }
      }
    }
    
    const sessionInfo = (req.session as any).branchSession;
    const userId = sessionInfo?.userId ?? null;
    const userName = sessionInfo?.displayName ?? null;

    // ══ أيّ جهازٍ تخصّ هذه الدفعة؟ ═══════════════════════════════════════
    // الوسم يقول الخدمة، والموظّف يقول الجهاز. فما دام للمريض جهازٌ واحد
    // فقط من النوع لا فرق — لكنه اليوم قد يملك اثنين، ودفعةٌ بلا هوية
    // تصير ديناً معلّقاً بين جهازين لا يُعرف صاحبه بعد شهر.
    //
    // ولا تخمين: إمّا جهازٌ محدَّد وإمّا إقرارٌ صريح بأنها «رصيد جهاز
    // قديم/غير مخصَّص». والصمت يُردّ ٤٠٠ مع قائمة الأجهزة ليختار الموظّف.
    const entriesArray = Array.isArray(treatmentEntries) ? treatmentEntries : [];
    if (hasMixedDeviceEntries(entriesArray)) {
      return res.status(400).json({
        message: "دفعة الجهاز معاملةٌ لجهازٍ واحد — سجّل الجهاز في دفعة مستقلّة",
      });
    }
    const taggedType = entriesArray.length > 0
      ? entriesArray.map((e: any) => e?.treatmentType).filter(Boolean).join("، ")
      : (input as any).paymentTreatmentType;
    //  **النوعُ المتقاعد لا يُباع من هذا الباب** (§4.fx) — إلّا دفعةً لمن اشتراه قبل اليوم.
    const retiredTagged = retiredPhysioTypesIn(taggedType);
    if (retiredTagged.length > 0 && !(await patientOwnsPhysioTypes(Number((input as any).patientId), retiredTagged))) {
      return res.status(400).json({ message: RETIRED_TYPE_ERROR(retiredTagged[0]) });
    }
    const deviceService = deviceServiceOfPaymentType(taggedType);
    if (deviceService === "mixed") {
      return res.status(400).json({
        message: "دفعة الجهاز معاملةٌ لجهازٍ واحد — سجّل الجهاز في دفعة مستقلّة",
      });
    }
    // ══ **والحالةُ الموسومة يجب أن تكون حالتَه هو** ═══════════════════════
    // النافذةُ لا تعرض إلّا حالاتِ المريض، لكنّ العرضَ ليس حراسة: وسمٌ من
    // نافذةٍ قديمة أو طلبٍ مصنوعٍ بيدٍ كان يُدخل مالَ مريضِ علاجٍ طبيعي في
    // قسم الأجهزة بلا اعتراض. والفحصُ هنا — لا في الواجهة — هو ما يجعل
    // القاعدةَ حقيقية.
    if (deviceService === "prosthetic" || deviceService === "medical_support") {
      if (!(await patientOwnsCase(input.patientId, deviceService))) {
        return res.status(400).json({
          message: deviceService === "prosthetic"
            ? "لا توجد حالة أطراف صناعية على ملفّ هذا المريض — راجع نوع الدفعة"
            : "لا توجد حالة مساند طبية على ملفّ هذا المريض — راجع نوع الدفعة",
        });
      }
    }

    // القرار والكتابة معاً داخل معاملة واحدة (انظر `createPaymentAttributed`).
    // فما يُقرَّر هنا لا يُبنى على لقطةٍ قد تشيخ قبل الإدراج.
    const attribution = deviceService
      ? {
          serviceType: deviceService,
          requestedEpisodeId: requestedEpisodeId,
          explicitLegacy: unallocatedDeviceBalance === true,
        }
      : null;
    //  ══ **ولا علمَ مجّانيّةٍ من العميل يُخزَّن** (إصلاحُ ٢٠٢٦-٠٩-٢١) ═══
    //  `input` مبنيٌّ من جسم الطلب، فيحمل `isFreeSessions` كما أرسله العميل.
    //  والمسارُ المفرد كان يكتب `{ ...input }` كما هو — فموظّفُ استقبالٍ
    //  يملك `canAddPayments` يرسل `isFreeSessions: true` بعددِ جلسات،
    //  **فتُخزَّن الهديّةُ وترتفع خطتُه** رغم أنه لا يملك المنحَ المجّانيّ.
    //  مُثبَتٌ حيّاً قبل الإصلاح: الخطةُ ١٠ ⟶ ١٥ من حساب استقبال.
    //  فالقيمةُ المُصرَّح بها تُكتب فوقها **قبل أيّ إدراج**، فلا يبقى للعميل
    //  أثرٌ في العمود — والبنودُ لها `entryIsFree` بالبوّابة نفسِها.
    (input as any).isFreeSessions = isFreeSessions;
    //  ══ **والمجّانيُّ صفرٌ حتماً** (مراجعةُ Codex الحادية عشرة) ══════════
    //  قاعدةُ المالك: «وان اشر مجاني فتحسب جلسات لكن **اموال لاتحسب**».
    //  والمسارُ المفرد (بلا `treatmentEntries`) كان يكتب `input.amount` كما
    //  وصل: طلبٌ بـ`isFreeSessions: true` ومبلغٍ موجب **يتخطّى حارس «لا
    //  متبقّي»** (لأنه «مجّانيّ»)، ثمّ يُخزَّن المالُ مقبوضاً، **ولا قيدَ
    //  يومية يُنشأ له** (`!isFreeSessions` شرطُ القيد) — فيرتفع مدفوعُ
    //  المريض بلا سطرٍ في الدفتر. مُثبَتٌ حيّاً قبل الإصلاح.
    //
    //  **والبنودُ لم تكن تُصاب**: علمٌ علويٌّ مرفوع يجعل `entryIsFree` صادقةً
    //  لكلّ بند، فتُكتب أصفاراً أصلاً؛ و«شبكةُ الأمان» محروسةٌ بـ
    //  `!isFreeSessions`. فالتصحيحُ يمسّ المسارَ المفرد وحده.
    if (isFreeSessions) (input as any).amount = 0;
    //  ══ **والصفُّ ورصيدُه في الخطة يقعان معاً أو لا يقع شيء** ═══════════
    //  كان الإدراجُ يُلتزَم ثمّ تُفتَح معاملةٌ ثانية للخطة — ففشلٌ بينهما
    //  يترك هديّةً مخزَّنةً وعدّادَ صاحب الخطة ساكناً، وإعادةُ المحاولة
    //  تُنتج هديّةً ثانية. فصارا في معاملةٍ واحدة، والوسمُ `plan_credited`
    //  يُكتب فيها فلا يُقيَّد الصفُّ مرّتين.
    const writePaymentTx = async (tx: any, values: any) => {
      //  **والقفلُ قبل الإدراج لا بعده**: الإدراجُ يأخذ `FOR KEY SHARE`
      //  (متوافقٌ مع نفسِه)، ثمّ يطلب `creditGiftToPlanTx` ترقيتَه إلى
      //  `FOR UPDATE` — فهديّتان متزامنتان تتجمّدان بدل أن تتسلسلا.
      await storage.lockPatientForGiftTx(tx, values);
      const payment = attribution
        ? await storage.createPaymentAttributed(values, attribution, tx)
        : await storage.createPayment(values, tx);
      await storage.creditGiftToPlanTx(tx, payment);
      return payment;
    };
    //  الخطّةُ على الدفعات التي كتبتها هذه المعاملة (المدفوعةِ منها وحدها) — وخطؤها يُرجع المعاملةَ كلَّها.
    let createdInstallment: { id: number; caseId: number; totalAmount: number } | null = null;
    const openInstallmentTx = async (tx: any, written: any[]) => {
      if (!installmentInput) return;
      const paid = written.filter((p) => !p.isFreeSessions && Number(p.amount) > 0);
      if (paid.length === 0) throw new InstallmentError(400, "خطّةُ الأقساط تُفتح مع دفعةٍ مبلغُها أكبر من صفر");
      createdInstallment = await createPlanFromPaymentsTx(tx, paid, installmentInput, { userId, userName });
    };
    const writePayment = async (values: any) => await db.transaction(async (tx) => {
      const p = await writePaymentTx(tx, values);
      await openInstallmentTx(tx, [p]);
      return p;
    });
    //  وسطرُ تدقيق الخطّة بعد التزامها — كسطر الدفعة.
    const auditInstallment = async () => {
      if (!createdInstallment) return;
      await logAudit({
        entityType: "installment_plan", entityId: createdInstallment.id, action: "create", userId, userName,
        branchId: input.branchId, newValues: { ...createdInstallment, ...installmentInput },
        ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
      });
    };

    //  كم صفَّ دفعةٍ **التُزم فعلاً** — لا يُقال «لم يُحفَظ شيء» بعد التزام.
    let committedPayments = 0;

    try {

    if (treatmentEntries && Array.isArray(treatmentEntries) && treatmentEntries.length > 0) {
      //  ══ **وبنودُ الطلب الواحد تُلتزَم معاً أو لا يقع منها شيء** ════════
      //  كلُّ بندٍ كان معاملةً مستقلّة، فبندٌ يلتزم وآخرُ يفشل يترك دفعةً
      //  محفوظة **ورصيدَها في الخطة** بينما يقول الردُّ «لم يُحفَظ شيء» —
      //  فيُعيد الموظّفُ الإرسالَ فتتضاعف الدفعةُ والهديّةُ معاً. فصار
      //  الإدراجُ كلُّه معاملةً واحدة. **واليوميةُ والتدقيقُ يبقيان بعدها
      //  خارجها كما كانا** — لا تتغيّر معامَليّتُهما في هذه التمريرة.
      const created: { payment: any; freeEntry: boolean }[] = await db.transaction(async (tx) => {
        const rows: { payment: any; freeEntry: boolean }[] = [];
        //  ══ **والقفلُ مرّةً واحدة قبل أوّل إدراج** (مراجعةُ Codex العاشرة) ══
        //  إدراجُ صفّ دفعةٍ يأخذ `FOR KEY SHARE` على صفّ المريض بمفتاحه
        //  الأجنبيّ — **وهي متوافقةٌ مع نفسِها**. فدفعةٌ مختلطة (بندٌ مدفوعٌ
        //  ثمّ هديّة) كانت تُدرج المدفوعَ أوّلاً ثمّ يطلب `lockPatientForGiftTx`
        //  ترقيتَه إلى `FOR UPDATE` عند بند الهديّة: طلبان متزامنان بالشكل
        //  نفسِه يمسكان `KEY SHARE` معاً ثمّ ينتظر كلٌّ ترقيةَ الآخر ⟶
        //  **`deadlock detected`** يُردّ به طلبٌ مشروع بـ٥٠٠.
        //
        //  فيُسأل `giftEntersPlan` عن **البنود كلِّها** ويُقفَل قبل أيّ إدراج.
        //  **والبوّابةُ هي بوّابةُ القيد بحرفها** — لا شرطَ ثالث — فلا يُقفَل
        //  ما لا يُقيَّد (دفعةٌ كلُّها مدفوعة لا تُسلسَل بلا سبب).
        const batchLocksPlan = treatmentEntries.some((e: any) => storage.giftEntersPlan({
          isFreeSessions: entryIsFree(e),
          paymentTreatmentType: e?.treatmentType,
          sessionCount: e?.sessionCount,
        }));
        if (batchLocksPlan) await storage.lockPatientPlanRowTx(tx, Number((input as any).patientId));
        for (const entry of treatmentEntries) {
          const freeEntry = entryIsFree(entry);
          if (entry.cost > 0 || freeEntry) {
            const payment = await writePaymentTx(tx, {
              ...input,
              amount: freeEntry ? 0 : entry.cost,
              notes: input.notes ? `${input.notes} - ${entry.treatmentType} (${entry.sessionCount} جلسة)` : `${entry.treatmentType} (${entry.sessionCount} جلسة)`,
              paymentTreatmentType: entry.treatmentType,
              sessionCount: entry.sessionCount,
              isFreeSessions: freeEntry,
            });
            rows.push({ payment, freeEntry });
          }
        }
        // SAFETY NET: أنواع الطرف/المسند بمبلغ يدوي تصل بكلفة إدخال = 0، فلا
        // تنشئ الحلقة أعلاه أي دفعة رغم وجود مبلغ حقيقي في input.amount. في هذه
        // الحالة ننشئ دفعة واحدة بالمبلغ اليدوي ووسم النوع — فلا يضيع أي مبلغ.
        if (rows.length === 0 && !isFreeSessions && Number(input.amount) > 0) {
          rows.push({ payment: await writePaymentTx(tx, { ...input }), freeEntry: false });
        }
        await openInstallmentTx(tx, rows.map((r) => r.payment));
        return rows;
      });
      committedPayments = created.length;
      for (const { payment, freeEntry } of created) {
        // تلقائي: إنشاء قيد محاسبي مزدوج (لا يؤثر على الدفعة في حال فشل)
        if (!freeEntry && payment.amount > 0) {
          await createJournalForPayment(payment, userId);
        }
        await logAudit({
          entityType: "payment",
          entityId: payment.id,
          action: "create",
          userId, userName,
          branchId: payment.branchId,
          newValues: payment,
          ipAddress: req.ip ?? null,
          userAgent: req.get("user-agent") ?? null,
        });
      }
      await auditInstallment();
      res.status(201).json(created[0]?.payment
        ? { ...created[0].payment, installmentPlanId: (createdInstallment as any)?.id ?? null }
        : { message: "No payments created" });
    } else {
      const payment = await writePayment({ ...input });
      committedPayments = 1;
      if (!isFreeSessions && payment.amount > 0) {
        await createJournalForPayment(payment, userId);
      }
      await logAudit({
        entityType: "payment",
        entityId: payment.id,
        action: "create",
        userId, userName,
        branchId: payment.branchId,
        newValues: payment,
        ipAddress: req.ip ?? null,
        userAgent: req.get("user-agent") ?? null,
      });
      await auditInstallment();
      res.status(201).json({ ...payment, installmentPlanId: (createdInstallment as any)?.id ?? null });
    }
    } catch (err: any) {
      // هوية جهازٍ غير صالحة — جوابُ عملٍ من داخل المعاملة، لا 500.
      if (err instanceof DeviceEpisodeError) {
        return res.status(err.status).json({ message: err.message });
      }
      //  وخطّةُ أقساطٍ رُفضت (قسمان، لا دين، خطّةٌ قائمة) — المعاملةُ ارتدّت كلُّها، فلا دفعةَ حُفظت.
      if (err instanceof InstallmentError && committedPayments === 0) {
        return res.status(err.status).json({ message: `${err.message} — لم تُحفظ الدفعة.` });
      }
      //  ══ **والفشلُ يُقال، ولا يبقى الطلبُ معلَّقاً** ══════════════════════
      //  المعالِجُ غيرُ متزامن، وExpress 4 لا يلتقط رفضَ الوعود — فخطأٌ غيرُ
      //  متوقَّع (عطلُ قاعدةٍ عابر، مهلةُ قفل) كان يخرج رفضاً غيرَ ملتقَط:
      //  **لا يصل الطلبَ ردٌّ إطلاقاً** وتدور شاشةُ الموظّف بلا نهاية.
      //  والمعاملةُ تكون قد تراجعت كاملةً، فلا صفَّ ولا نصفَ كتابة — والذي
      //  ينقص هو أن يُقال ذلك. (نفسُ درس نقاط المحادثات، القسم ٤.ag.)
      console.error("[payments] فشلٌ غيرُ متوقَّع في تسجيل الدفعة:", err);
      //  **ولا يُقال «لم يُحفَظ شيء» بعد التزام.** الإدراجُ صار معاملةً
      //  واحدة، فالفشلُ قبلها يعني صفرَ كتابة فعلاً؛ أمّا الفشلُ بعدها
      //  (اليوميةُ أو التدقيق) فالدفعةُ محفوظةٌ — وإعادةُ الإرسال تضاعفها.
      if (committedPayments > 0) {
        return res.status(500).json({
          message: "سُجِّلت الدفعة، لكن تعذّر إكمال قيدها المحاسبي. لا تُعِد التسجيل — أبلغ المسؤول.",
        });
      }
      return res.status(500).json({
        message: "تعذّر تسجيل الدفعة — لم يُحفَظ شيء. أعد المحاولة، وإن تكرّر فأبلغ المسؤول.",
      });
    }
  });

  // ══ حذف دفعة — دائماً محميّ (تحكّمُ تصحيح الدفعات، القسم ب، 2026-08-29)
  // ═══════════════════════════════════════════════════════════════════════
  // المسؤولُ العامّ وحده يحذف مباشرةً؛ وكلُّ مَن سواه يحمل «طلب تصحيح المدفوعات»
  // — مديرُ الفرع بمن فيه — يقدّم طلباً معلَّقاً يعتمده المسؤولُ من
  // `server/payments/correction_routes.ts`. و«حذف المدفوعات» تقاعد (ترحيل ٢٠٨،
  // §4.hh التكملة ٤): المفتاحُ الذي يعدّل هو نفسُه الذي يحذف.

  /** **دفعةُ الاسترجاع لا تُعدَّل ولا تُحذف** (§4.fz): كتبها اعتمادُ طلبٍ بسنده — وتصحيحُها استرجاعٌ آخر أو دفعة. */
  async function refundPaymentGuard(id: number, res: any): Promise<boolean> {
    const r = await db.execute(sql`SELECT id FROM patient_refund_requests WHERE payment_id = ${id} LIMIT 1`);
    if (r.rows.length) {
      res.status(400).json({ message: `هذه دفعةُ استرجاع (سند ${(r.rows[0] as any).id}) — لا تُعدَّل ولا تُحذف` });
      return false;
    }
    return true;
  }

  app.delete("/api/payments/:id", isAuthenticated, async (req, res) => {
    //  **«طلب تصحيح المدفوعات» وحده** (§4.hh التكملة ٤ — `paymentDeleteMode`): المسؤولُ يحذف مباشرةً، وحاملُ المفتاح يطلب، و«حذف المدفوعات» لا يمنح.
    if (!paymentDeleteMode({ ...(req.session as any)?.branchSession, permissions: getPermissions(req) })) {
      return res.status(403).json({ message: "ليس لديك صلاحية لحذف المدفوعات" });
    }

    const id = Number(req.params.id);
    //  معرّفٌ ليس رقماً كان يصل استعلاماً يرمي خارجَ أيّ `try` — رفضٌ بلا ردّ (§4.hh).
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ message: "دفعة غير صالحة" });
    const sessionInfo = (req.session as any).branchSession;
    const userId = sessionInfo?.userId ?? null;
    const userName = sessionInfo?.displayName ?? null;
    const isAdmin = Boolean(sessionInfo?.isAdmin);

    // نطاقُ الفرع — كان غائباً هنا رغم وجوده في PATCH؛ صار زميلاً له
    // صراحةً: حذفٌ عبر فرعٍ آخر يُردّ ٤٠٣ قبل أن يُقرأ سببٌ أو يُكتب طلب.
    const allowedBranches = accessibleBranchesFor(req);
    if (allowedBranches !== null) {
      const [existingPayment] = await db.select().from(payments).where(eq(payments.id, id));
      if (!existingPayment) return res.status(404).json({ message: "الدفعة غير موجودة" });
      if (!allowedBranches.includes(existingPayment.branchId)) {
        return res.status(403).json({ message: "لا يمكنك حذف دفعة من فرع آخر" });
      }
    }

    if (!(await refundPaymentGuard(id, res))) return;
    const reason = strOrNull(req.body?.reason);
    if (!reason) {
      return res.status(400).json({ message: "سبب التصحيح مطلوب لحذف دفعة" });
    }

    try {
      const actor = { userId, userName, role: sessionInfo?.role ?? null };
      if (isAdmin) {
        const result = await applyPaymentCorrectionDirect({
          paymentId: id, action: "delete", rawPatch: {}, reason, actor,
        });
        return res.json({ ok: true, applied: true, payment: result.payment });
      }
      const result = await requestPaymentCorrection({
        paymentId: id, action: "delete", rawPatch: {}, reason, actor,
        accessibleBranches: allowedBranches,
      });
      return res.status(202).json({ status: "pending", request: result.request });
    } catch (err: any) {
      if (err instanceof CorrectionError) return res.status(err.status).json({ message: err.message });
      //  **ولا `throw err`** (§4.hh): رفضٌ غيرُ ملتقَط في Express 4 لا يُردّ عليه. والكاتبان معاملةٌ واحدة ترتدّ كلُّها.
      console.error("[payments] فشلٌ غيرُ متوقَّع في حذف الدفعة:", err);
      return res.status(500).json({ message: "تعذّر حذف الدفعة — لم يُحذف شيء. أعد المحاولة، وإن تكرّر فأبلغ المسؤول." });
    }
  });

  // ══ «انسبها إلى قسمها» — للمسؤول العامّ وحده (§4.hh) ═══════════════════════
  //  دفعةٌ «بلا قسم» (لا تعدّها أيُّ بطاقة) صحيحةُ المبلغ: لا تحتاج تصحيحاً لتعود إلى قسمها. والكتابةُ في `rehomePaymentDirect`
  //  بأقفال التصحيح وقيده وخطط أقساطه؛ وغيرُ المسؤول لا يصلها (والتصحيحُ المعتمَد يعيد نسبتها أيضاً).
  app.post("/api/payments/:id/rehome", isAuthenticated, async (req, res) => {
    const s = (req.session as any)?.branchSession;
    if (!s?.isAdmin) return res.status(403).json({ message: "إعادةُ نسبة الدفعة إلى قسمها للمسؤول العام وحده" });
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ message: "دفعة غير صالحة" });
    if (!(await refundPaymentGuard(id, res))) return;
    try {
      const out = await rehomePaymentDirect({
        paymentId: id, actor: { userId: s.userId ?? null, userName: s.displayName ?? null, role: s.role ?? null },
      });
      return res.json(out);
    } catch (err: any) {
      if (err instanceof CorrectionError) return res.status(err.status).json({ message: err.message });
      console.error("[payments] فشلٌ غيرُ متوقَّع في إعادة نسبة الدفعة:", err);
      return res.status(500).json({ message: "تعذّرت إعادةُ نسبة الدفعة — لم يتغيّر شيء. أعد المحاولة." });
    }
  });

  // ══ بيانات جلسات الدفعة — عمليّةٌ صرفة: عددُ الجلسات وحده (متابعةُ تحكّم
  // تصحيح الدفعات، 2026-08-29) ═══════════════════════════════════════════
  // كانت هذه النقطة تكتب `paymentTreatmentType` **دائماً** — حتى حين لا
  // يصل في الطلب أصلاً (`undefined ?? null` ⟶ NULL يمحو النوعَ المحفوظ
  // صامتاً). صارت الآن: الغيابُ لا يمسّ العمود إطلاقاً؛ وتغييرٌ يتطابق مع
  // المخزَّن بعد التطبيع (نفسُ فاحص `diffPaymentPatch` القانونيّ من مسار
  // التصحيح — لا خوارزميةَ تطابقٍ ثانية) يُتجاهَل بصمتٍ لا بكتابة؛ وتغييرٌ
  // فعليّ يُرَدّ **قبل أيّ كتابة** بـ٤٠٠ يدلّ على المسار الصحيح — هذه
  // النقطةُ لم تعد تعيد وسم دفعةٍ أبداً، فحارسُ إسناد الجهاز القديم
  // (الذي كان يمنع تعارضاً بعد وقوعه) لم يعد له موضع: التعارضُ لا يصل
  // إلى الكتابة أصلاً.
  app.patch("/api/payments/:id/session-info", isAuthenticated, async (req, res) => {
    //  **المفتاحُ يحكم لا الدور** (قرارُ المالك ٢٠٢٦-٠٩-٣٠، تدقيقُ لوحة الصلاحيات): «إن كان الزرّ مطفأً
    //  على أيٍّ كان — مدير أو موظّف — فلا يتمكّن؛ وإن كان مفعّلاً فيتمكّن». والمسؤولُ العامّ وحده فوقه.
    const ps = (req.session as any)?.branchSession;
    //  و«طلب تصحيح المدفوعات» (§4.hh — `request_all`): عددُ الجلسات طلبٌ يعتمده المسؤول، لا تعديلٌ مباشر.
    const editMode = paymentEditMode(ps);
    if (!editMode) {
      return res.status(403).json({ message: "ليس لديك صلاحية تعديل الدفعات" });
    }
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ message: "دفعة غير صالحة" });
    const [existing] = await db.select().from(payments).where(eq(payments.id, id));
    if (!existing) return res.status(404).json({ message: "الدفعة غير موجودة" });
    const allowed = accessibleBranchesFor(req);
    if (allowed !== null && !allowed.includes(existing.branchId)) {
      return res.status(403).json({ message: "لا يمكنك تعديل دفعة من فرع آخر" });
    }
    if (!(await refundPaymentGuard(id, res))) return;

    const { sessionCount, paymentTreatmentType } = req.body;
    const diff = diffPaymentPatch(existing, { paymentTreatmentType });
    if (diff.changed.paymentTreatmentType !== undefined) {
      return res.status(400).json({
        message: "تغييرُ نوع العلاج المدفوع لم يعد يُقبل من هذه النقطة — استعمل تعديل الدفعة (PATCH /api/payments/:id)، وقد يتطلّب سبباً وتصحيحاً معتمَداً",
      });
    }

    if (editMode === "request_all") {
      const reason = strOrNull(req.body?.reason);
      if (!reason) return res.status(400).json({ message: "سبب التصحيح مطلوب — تعديلُك يُرسَل طلباً يعتمده المسؤول" });
      try {
        const result = await requestPaymentCorrection({
          paymentId: id, action: "update", rawPatch: { sessionCount }, reason,
          actor: { userId: ps?.userId ?? null, userName: ps?.displayName ?? null, role: ps?.role ?? null },
          accessibleBranches: allowed, allFields: true,
        });
        return res.status(202).json({ status: "pending", request: result.request });
      } catch (err: any) {
        if (err instanceof CorrectionError) return res.status(err.status).json({ message: err.message });
        console.error("[payments] فشلٌ غيرُ متوقَّع في طلب تصحيح جلسات الدفعة:", err);
        return res.status(500).json({ message: "تعذّر إرسال طلب التصحيح — لم يُحفَظ شيء. أعد المحاولة." });
      }
    }

    const updated = await storage.updatePaymentSessionInfo(id, sessionCount ?? null);
    const s = (req.session as any).branchSession;
    await logAudit({
      entityType: "payment", entityId: id, action: "update",
      userId: s?.userId ?? null, userName: s?.displayName ?? null,
      branchId: updated?.branchId ?? existing.branchId ?? null,
      oldValues: { sessionCount: existing.sessionCount },
      newValues: { sessionCount: sessionCount ?? null },
      ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
      notes: "تعديل عدد جلسات الدفعة — عمليٌّ صرف، لا يمسّ نوع العلاج",
    });
    res.json(updated);
  });

  // ══ تعديل دفعة — مباشرٌ للحقول المباشرة، محميٌّ لغيرها (تحكّمُ تصحيح
  // الدفعات، القسم ب، 2026-08-29) ══════════════════════════════════════════
  // **وصار للمسؤول العامّ وحده** (§4.hh التكملة ٤): غيرُه كلُّ تعديله طلبٌ (`request_all`).
  // الملاحظاتُ وعددُ الجلسات فوريّان للمسؤول. المبلغُ والتاريخُ الماليّ ونوعُ
  // العلاج المدفوع وعلمُ «جلسات مجانية» محميّة: تغييرٌ فعليّ في أيٍّ منها
  // يفتح تصحيحاً — يطبّقه المسؤولُ العامّ فوراً، ويقدّمه غيرُه (مديرُ الفرع
  // بمن فيه) طلباً معلَّقاً. **ولا حقلَ يُطبَّق جزئياً بينما إخوته المحمية
  // تنتظر**: تغيّرٌ محميٌّ يسحب معه أيّ تغيّرٍ مباشرٍ رافقه إلى نفس التصحيح.
  app.patch("/api/payments/:id", isAuthenticated, async (req, res) => {
    const permissions = getPermissions(req);
    //  ══ **طريقان لا ثالثَ لهما** (`paymentEditMode` — `shared/payment_correction_access.ts`، §4.hh التكملة ٤) ══
    //  المسؤولُ العامّ مباشرةً · وحاملُ «طلب تصحيح المدفوعات» ⟵ **كلُّ ما يغيّره طلبٌ** (حتى الملاحظةُ وعددُ الجلسات) ولا يُطبَّق شيءٌ قبل
    //  الاعتماد. و«تعديل المدفوعات» تقاعد (ترحيل ٢٠٨): لا «محميَّ طلبٌ والملاحظةُ مباشرة» لأحدٍ بعد اليوم.
    const editMode = paymentEditMode({ ...(req.session as any)?.branchSession, permissions });
    if (!editMode) {
      return res.status(403).json({ message: "ليس لديك صلاحية لتعديل المدفوعات" });
    }

    const branchSession = (req.session as any).branchSession;
    const isAdmin = Boolean(branchSession?.isAdmin);
    const userId = branchSession?.userId ?? null;
    const userName = branchSession?.displayName ?? null;

    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ message: "دفعة غير صالحة" });
    // Branch isolation — same guard as /session-info: a branch-A user must not
    // edit (or retag, which restructures cases) another branch's payments.
    const allowedBranches = accessibleBranchesFor(req);
    if (allowedBranches !== null) {
      const [existingPayment] = await db.select().from(payments).where(eq(payments.id, id));
      if (!existingPayment) return res.status(404).json({ message: "الدفعة غير موجودة" });
      if (!allowedBranches.includes(existingPayment.branchId)) {
        return res.status(403).json({ message: "لا يمكنك تعديل دفعة من فرع آخر" });
      }
    }
    const { amount, notes, sessionCount, paymentTreatmentType, customDate, isFreeSessions, reason, giftCount } = req.body;
    const [beforeEdit] = await db.select().from(payments).where(eq(payments.id, id));
    if (!beforeEdit) return res.status(404).json({ message: "الدفعة غير موجودة" });
    if (!(await refundPaymentGuard(id, res))) return;
    //  **«منها مهداة» على التعديل بصلاحية الهدية نفسِها** (§4.ht التكملة ٣) — «اعتماد الخصم» أو المسؤول العام، كما في «إضافة دفعة».
    //  قارئٌ واحد مع `diffPaymentPatch` (`parseGiftCount`) — فلا يتخطّى `true` أو غيرُ العدد هذا الحارسَ ثمّ يُقرأ هناك هدية.
    let wantsGift = false;
    try { wantsGift = (parseGiftCount(giftCount) ?? 0) > 0; } catch (e: any) {
      return res.status(e?.status ?? 400).json({ message: e?.message ?? "«منها مهداة» عددٌ صحيح غير سالب" });
    }
    if (wantsGift && !(isAdmin || permissions?.canApproveDiscount === true)) {
      return res.status(403).json({ message: "الجلسات المهداة تحتاج صلاحية «اعتماد الخصم» — اطلبها من المسؤول" });
    }

    try {
      const diff = diffPaymentPatch(beforeEdit, {
        amount, customDate, paymentTreatmentType, isFreeSessions, notes, sessionCount, giftCount,
      });
      // نفسُ حارس إسناد الجهاز القائم — يُفحَص دائماً، محمياً كان التغييرُ
      // أم لا (بلا أثرٍ إن لم يُلمَس `paymentTreatmentType` فعلاً).
      assertDeviceAttributionCompatible(beforeEdit, diff.changed);
      //  **ولا يُعاد وسمُ دفعةٍ إلى نوعٍ متقاعد لم يشترِه صاحبُها** (§4.fx).
      if (diff.changed.paymentTreatmentType !== undefined) {
        const before = retiredPhysioTypesIn(beforeEdit.paymentTreatmentType);
        const added = retiredPhysioTypesIn(diff.changed.paymentTreatmentType as any).filter((t) => !before.includes(t));
        if (added.length > 0 && !(await patientOwnsPhysioTypes(beforeEdit.patientId, added))) {
          return res.status(400).json({ message: RETIRED_TYPE_ERROR(added[0]) });
        }
      }

      if (editMode === "request_all") {
        if (Object.keys(diff.changed).length === 0) {
          return res.status(400).json({ message: "لم يتغيّر شيءٌ في الدفعة — لم يُرسَل طلب" });
        }
        const requestReason = strOrNull(reason);
        if (!requestReason) {
          return res.status(400).json({ message: "سبب التصحيح مطلوب — تعديلُك يُرسَل طلباً يعتمده المسؤول" });
        }
        const result = await requestPaymentCorrection({
          paymentId: id, action: "update",
          rawPatch: { amount, customDate, paymentTreatmentType, isFreeSessions, notes, sessionCount, giftCount },
          reason: requestReason, actor: { userId, userName, role: branchSession?.role ?? null },
          accessibleBranches: allowedBranches, allFields: true,
        });
        return res.status(202).json({ status: "pending", request: result.request });
      }

      //  وما بعد هذا للمسؤول العامّ وحده (`editMode === "direct"` ⟺ `isAdmin`) — ولا طلبَ يُكتب هنا.
      if (editMode !== "direct" || !isAdmin) {
        return res.status(403).json({ message: "ليس لديك صلاحية لتعديل المدفوعات" });
      }

      if (!diff.touchesProtected && !diff.changed.giftSplit) {
        // ══ مباشرٌ وفوريّ للمسؤول — بلا سببٍ، بلا طلب، وبلا لمسِ القيد إطلاقاً ═════
        const updateData: any = {};
        if (diff.changed.notes !== undefined) updateData.notes = diff.changed.notes;
        if (diff.changed.sessionCount !== undefined) updateData.sessionCount = diff.changed.sessionCount;
        if (Object.keys(updateData).length === 0) {
          return res.json(beforeEdit);
        }
        const updated = await storage.updatePayment(id, updateData);
        await logAudit({
          entityType: "payment", entityId: id, action: "update",
          userId, userName,
          branchId: updated?.branchId ?? beforeEdit.branchId ?? null,
          oldValues: beforeEdit, newValues: updated ?? undefined,
          ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
          notes: "تعديلٌ مباشر — ملاحظات/عدد جلسات فقط، بلا مسّ للمال",
        });
        return res.json(updated);
      }

      //  و«منها مهداة» وحدها (بلا مالٍ يتغيّر) لا تطلب سبباً من المسؤول — كتعديل عدد الجلسات؛ والسطرُ يقولها (§4.ht التكملة ٣).
      const correctionReason = strOrNull(reason)
        ?? (!diff.touchesProtected && diff.changed.giftSplit ? `منها مهداة: ${diff.changed.giftSplit} جلسة هدية` : null);
      if (!correctionReason) {
        return res.status(400).json({
          message: "سبب التصحيح مطلوب لتعديل المبلغ أو التاريخ المالي أو نوع العلاج أو علم الجلسات المجانية",
        });
      }
      const actor = { userId, userName, role: branchSession?.role ?? null };
      const rawPatch = { amount, customDate, paymentTreatmentType, isFreeSessions, notes, sessionCount, giftCount };

      const result = await applyPaymentCorrectionDirect({
        paymentId: id, action: "update", rawPatch, reason: correctionReason, actor,
        oldCaseCost: parseOldCaseCostInput(req.body?.oldCaseCost),
      });
      return res.json(result.payment);
    } catch (err: any) {
      if (err instanceof CorrectionError) return res.status(err.status).json({ message: err.message, ...(err.data ? { code: err.code, ...err.data } : {}) });
      //  ══ **ولا رفضٌ عارٍ يخرج من معالجٍ غيرِ متزامن** ═══════════════════
      //  `throw err` هنا كان يصير رفضاً غيرَ ملتقَط في Express 4: **فلا يصل
      //  الطلبَ ردٌّ إطلاقاً**، وتخرج العمليةُ نفسُها حيث لا معالجَ لـ
      //  `unhandledRejection`. أمسكه شكلُ الجمود أعلاه حيّاً — خطأُ قاعدةٍ
      //  عابر (`deadlock detected`) يُسقط الخادم بدل أن يُردّ ٥٠٠.
      //
      //  **و«لم يُحفَظ شيء» صادقةٌ هنا بلا شرط**: كلُّ كاتبٍ في هذا المسار
      //  معاملةٌ واحدة ترتدّ بكاملها (`storage.updatePayment` ·
      //  `applyPaymentCorrectionDirect` · `requestPaymentCorrection`)، ولا
      //  خطوةَ بعد الالتزام تصل هذه المصيدة — `logAudit` تبتلع خطأها بحكم
      //  تصميمها فلا تُفشل الطلبَ أصلاً (مُثبَتٌ حيّاً). فلو أُضيفت يوماً
      //  خطوةٌ بعد الالتزام وجب أن تُفرَّق الرسالةُ كما في `POST /api/payments`.
      console.error("Error updating payment:", err);
      return res.status(500).json({
        message: "تعذّر تعديل الدفعة — لم يُحفَظ شيء. أعد المحاولة.",
      });
    }
  });

  // Documents
  app.post(api.documents.create.path, isAuthenticated, (req, res, next) => {
    upload.single('file')(req, res, (err: any) => {
      if (err?.code === "LIMIT_FILE_SIZE") return res.status(413).json({ message: "الملف أكبر من 10 ميغابايت" });
      if (err) return res.status(400).json({ message: "تعذّر قراءة الملف" });
      next();
    });
  }, async (req, res) => {
    try {
      const file = req.file;
      if (!file) {
        return res.status(400).json({ message: "لم يتم اختيار ملف" });
      }
      if (!(DOCUMENT_MIME as readonly string[]).includes(file.mimetype)) {
        return res.status(400).json({ message: "نوع الملف غير مقبول — صورة أو PDF فقط" });
      }

      const patientId = Number(req.body.patientId);
      const documentType = req.body.documentType || "report";

      const patient = await storage.getPatient(patientId);
      //  ومريضُ فرعٍ لا يصله المستخدمُ لا يُرفَع إلى ملفّه (§4.bo) — كان يُقبل أيُّ معرّف.
      if (!patient || !(await reachesPatient(req, patient))) {
        return res.status(404).json({ message: "المريض غير موجود" });
      }

      //  اسمُ الملفّ كما أرسله المتصفّح يصل بترميز latin1 (فيظهر «Ù…Ø±ÙŠØ¶») — يُعاد UTF-8.
      const fileName = Buffer.from(file.originalname, "latin1").toString("utf8");
      const document = await createDocumentWithFile({
        patientId, documentType, fileName, mimeType: file.mimetype, content: file.buffer,
      });

      res.status(201).json(document);
    } catch (err) {
      console.error("Error uploading document:", err);
      res.status(500).json({ message: "حدث خطأ أثناء رفع المستند" });
    }
  });

  //  **محتوى المستند** — بجلسةٍ تصل مريضَه وحدها (§4.cf). والمستندُ القديم الذي ضاع ملفُّه من قرص الخادم يقول ذلك صراحةً.
  app.get("/api/documents/:id/file", isAuthenticated, async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ message: "مستند غير صالح" });
    const doc = await getDocument(id);
    const patient = doc ? await storage.getPatient(doc.patientId) : null;
    //  §4.im التكملة (المراجعة) — **المعتمِدُ يفتح مرفقَ المعاينة الذي يُطلب منه اعتمادُه** ولو كان المريضُ خارج فروعه (الطابورُ للفروع كلِّها).
    const approverOfAttachment = Boolean(doc) && canApproveProtocols(getBranchSession(req) ?? ({} as any))
      && ((await db.execute(sql`SELECT 1 FROM physio_exam_attachments WHERE document_id = ${id} AND exam_id IS NOT NULL LIMIT 1`)) as any).rows?.length > 0;
    if (!doc || !patient || (!approverOfAttachment && !(await reachesPatient(req, patient)))) return res.status(404).json({ message: "المستند غير موجود" });
    const f = await getDocumentFile(id);
    if (!f) {
      return res.status(410).type("html").send(`<!doctype html><meta charset="utf-8"><body dir="rtl" style="font-family:sans-serif;padding:40px;text-align:center">
        <h2>الملفّ غير متوفّر</h2><p>رُفع قبل نقل المستندات إلى قاعدة البيانات وضاع من قرص الخادم — أعد رفعه من ملفّ المريض.</p></body>`);
    }
    const safeName = encodeURIComponent(doc.fileName);
    res.setHeader("Content-Type", f.mimeType);
    res.setHeader("Content-Length", String(f.sizeBytes));
    res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${safeName}`);
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.send(f.content);
  });

  // Delete document — admin or branch_manager (within branch)
  app.delete(api.documents.delete.path, isAuthenticated, async (req, res) => {
    if (!isAdminOrManager(req)) {
      return res.status(403).json({ message: "فقط المدير يمكنه حذف المستندات" });
    }

    const id = Number(req.params.id);
    const allowed = accessibleBranchesFor(req);
    if (allowed !== null) {
      // Documents are tied to a patient; verify the owning patient is
      // within the requester's accessible branches.
      const [doc] = await db.select().from(documents).where(eq(documents.id, id));
      if (!doc) return res.status(404).json({ message: "المستند غير موجود" });
      const patient = await storage.getPatient(doc.patientId);
      if (!patient || !(await reachesPatient(req, patient))) {
        return res.status(403).json({ message: "لا يمكنك حذف مستند خارج نطاقك" });
      }
    }
    //  §4.im (المراجعة) — **مرفقُ معاينةٍ لـ Bionic AI لا يُحذف من هنا**: المعاينةُ الموقّعة وخطّتُها قائمتان عليه (بصمتُها تتغيّر فتصير الخطّةُ
    //  «قديمة» لا تُعتمد)، ومسوّدةٌ مفتوحة تُزيله من قسم Bionic AI فيها. وما أُزيل من مسوّدةٍ (`removed_at`) يُحذف كغيره.
    const att = ((await db.execute(sql`SELECT a.exam_id, a.draft_id FROM physio_exam_attachments a WHERE a.document_id = ${id} AND a.removed_at IS NULL LIMIT 1`)) as any).rows?.[0];
    if (att) {
      return res.status(409).json({ code: "document_is_exam_attachment",
        message: att.exam_id ? "هذا الملفّ مرفقٌ في معاينةٍ موقّعة يقرؤه Bionic AI وتقوم عليه خطّتُها — لا يُحذف" : "هذا الملفّ مرفقٌ في معاينةٍ لم تُوقَّع بعد — أزِله من قسم Bionic AI في الاستمارة أوّلاً" });
    }
    await storage.deleteDocument(id);
    res.status(204).send();
  });

  // Daily Report for specific branch.
  // Non-admins can only request their own branch.
  app.get(api.reports.daily.path, isAuthenticated, async (req, res) => {
    const branchId = Number(req.params.branchId);
    const branchSession = (req.session as any).branchSession;
    if (!branchSession?.isAdmin && branchSession?.branchId !== branchId) {
      return res.status(403).json({ message: "غير مصرح لك بالوصول لهذا الفرع" });
    }
    if (!mayViewMoney(req)) {
      return res.status(403).json({ message: "ليس لديك صلاحية عرض المدفوعات" });
    }
    const branchPatients = await storage.getPatients(branchId);
    const branchPayments = await storage.getPaymentsByBranch(branchId);
    
    const sold = branchPatients.reduce((acc, p) => acc + (p.totalCost || 0), 0);
    const paid = branchPayments.reduce((acc, p) => acc + (p.amount || 0), 0);
    
    res.json({
      revenue: paid,
      sold,
      paid,
      remaining: sold - paid
    });
  });

  // Overall stats for all branches (for dashboard) - supports branchId filter
  app.get("/api/reports/overall", isAuthenticated, async (req, res) => {
    // Non-admins are pinned to their own branch; admin honours the query param
    // or omits it for cross-branch totals.
    const enforced = enforceBranchAccess(req);

    // Pure SQL aggregates — previously this loaded EVERY patient and EVERY
    // payment into memory just to sum them, which made the dashboard slow.
    const branchWhere = enforced !== undefined ? sql`AND branch_id = ${enforced}` : sql``;
    //  **والمحذوفُ خارج الطرفين** (ترحيل ٠٦٨): لا كلفتُه في «المبيعات» ولا
    //  مدفوعُه في «الوارد» — وإلّا ظهر «المتبقّي» عن ملفٍّ أُخرج من النظام.
    const [patAgg, payAgg] = await Promise.all([
      db.execute(sql`
        SELECT COUNT(*)::int AS total,
               COALESCE(SUM(total_cost), 0)::bigint AS sold,
               COUNT(*) FILTER (WHERE ${patientHasServiceAs("patients", "prosthetic")})::int AS amputees,
               COUNT(*) FILTER (WHERE ${patientHasServiceAs("patients", "physiotherapy")})::int AS physiotherapy,
               COUNT(*) FILTER (WHERE ${patientHasServiceAs("patients", "medical_support")})::int AS medical_support
        FROM patients WHERE deleted_at IS NULL ${branchWhere}
      `),
      db.execute(sql`
        SELECT COALESCE(SUM(amount), 0)::bigint AS paid FROM payments pay
         WHERE ${belongsToActivePatientSql("pay")} ${branchWhere}
      `),
    ]);
    const p = patAgg.rows[0] as any;
    const totalPaid = Number((payAgg.rows[0] as any)?.paid ?? 0);
    const totalSold = Number(p?.sold ?? 0);

    const money = mayViewMoney(req);
    //  «المتبقّي» = «الديون» (§4.bo): المدينون وحدهم بفرع القيد — كان صافياً يطرح أرصدةَ الدائنين.
    const debts = money ? await storage.getDebtsTotal(enforced ?? undefined) : 0;
    res.json({
      revenue: money ? totalPaid : 0,
      sold: money ? totalSold : 0,
      paid: money ? totalPaid : 0,
      remaining: money ? debts : 0,
      totalPatients: Number(p?.total ?? 0),
      amputees: Number(p?.amputees ?? 0),
      physiotherapy: Number(p?.physiotherapy ?? 0),
      medicalSupport: Number(p?.medical_support ?? 0)
    });
  });

  // All branches revenues endpoint (supports daily filter).
  // Non-admins only see their own branch in the response (a single-row map);
  // admins see every branch.
  app.get("/api/reports/all-branches", isAuthenticated, async (req, res) => {
    if (!mayViewMoney(req)) {
      return res.status(403).json({ message: "ليس لديك صلاحية عرض المدفوعات" });
    }
    const allowedBranchId = enforceBranchAccess(req);
    const allBranches = await storage.getBranches();
    const branches = allowedBranchId !== undefined
      ? allBranches.filter((b) => b.id === allowedBranchId)
      : allBranches;
    const daily = req.query.daily === "true";

    //  ══ **«اليوم» يومُ بغداد** (المراجعةُ الشاملة ٢٠٢٦-١٠-٠٢، §4.bo؛ §4.bd) ══
    //  كان `new Date(y, m, d)` بتوقيت الخادم (UTC على Render) — فاليومُ يبدأ الثالثةَ فجراً بتوقيت بغداد، وبطاقةُ
    //  الرئيسية التي تفتح هذه الصفحة تبدأه منتصفَ الليل، فيختلف الرقمان لدفعات ما بعد منتصف الليل.
    const todayYmd = baghdadTodayYmd();
    const todayBounds = baghdadDayBounds(todayYmd, todayYmd);
    const startOfDay = todayBounds.start!;
    const endOfDay = todayBounds.endExclusive!;

    // Two grouped aggregates instead of loading every patient + N payment
    // queries. Daily mode (owner's definitions, 2026-07-28): "sold" is the
    // day's cost-ledger sum (cost created today, any patient) and "paid" is
    // every payment collected today — not just from today's registrees.
    const [soldRows, paidRows] = await Promise.all([
      daily
        ? db.execute(sql`
            SELECT branch_id, COALESCE(SUM(amount), 0)::bigint AS sold
            FROM cost_entries ce
            WHERE ce.created_at >= ${startOfDay} AND ce.created_at < ${endOfDay}
              AND ce.source <> ${BALANCE_ONLY_COST_SOURCE}
              AND ${belongsToActivePatientSql("ce")}
            GROUP BY branch_id
          `)
        : db.execute(sql`
            SELECT branch_id, COALESCE(SUM(total_cost), 0)::bigint AS sold
            FROM patients WHERE deleted_at IS NULL GROUP BY branch_id
          `),
      daily
        ? db.execute(sql`
            SELECT branch_id, COALESCE(SUM(amount), 0)::bigint AS paid
            FROM payments pay
            WHERE pay.date >= ${startOfDay} AND pay.date < ${endOfDay}
              AND ${belongsToActivePatientSql("pay")}
            GROUP BY branch_id
          `)
        : db.execute(sql`
            SELECT branch_id, COALESCE(SUM(amount), 0)::bigint AS paid
            FROM payments pay
             WHERE ${belongsToActivePatientSql("pay")}
             GROUP BY branch_id
          `),
    ]);
    const soldBy = new Map((soldRows.rows as any[]).map((r) => [Number(r.branch_id), Number(r.sold)]));
    const paidBy = new Map((paidRows.rows as any[]).map((r) => [Number(r.branch_id), Number(r.paid)]));

    //  «المتبقّي» خارج وضع اليوم = «الديون» بفرع القيد (§4.bo، §4.bc) — كان كلفةَ فرع التسجيل ناقصَ دفع فرع القبض،
    //  فمريضٌ خدمتُه ودفعُه في فرعٍ آخر يظهر ديناً هنا وسالباً هناك. ووضعُ اليوم يبقى «بيعُ اليوم ناقصَ قبضِه».
    const debtsBy = new Map<number, number>();
    if (!daily) {
      await Promise.all(branches.map(async (b) => { debtsBy.set(b.id, await storage.getDebtsTotal(b.id)); }));
    }
    const result: Record<number, { revenue: number; sold: number; paid: number; remaining: number }> = {};
    for (const branch of branches) {
      const sold = soldBy.get(branch.id) ?? 0;
      const paid = paidBy.get(branch.id) ?? 0;
      result[branch.id] = { revenue: paid, sold, paid, remaining: daily ? sold - paid : (debtsBy.get(branch.id) ?? 0) };
    }

    res.json(result);
  });

  // Detailed financial report by branch with transactions grouped by date.
  // Non-admins can only request their own branch.
  app.get("/api/reports/detailed/:branchId", isAuthenticated, async (req, res) => {
    const branchId = parseInt(req.params.branchId);
    const branchSession = (req.session as any).branchSession;
    if (!branchSession?.isAdmin && branchSession?.branchId !== branchId) {
      return res.status(403).json({ message: "غير مصرح لك بالوصول لهذا الفرع" });
    }
    //  ══ `canViewReports` — كانت محجوبةً في الواجهة فقط (إصلاحٌ 2026-09-02)
    //  ═════════════════════════════════════════════════════════════════
    //  عنصرُ «التقارير المالية» في الشريط الجانبيّ يُخفى بهذا العَلَم
    //  (`Sidebar.tsx`)، لكنّ النقطةَ نفسَها كانت تكتفي بفحص الفرع — فطلبٌ
    //  مباشرٌ من مستخدمٍ لا يملك العَلَم كان يمرّ. صار العَلَمُ شرطاً هنا
    //  أيضاً، بلا تغييرٍ في حراسة الفرع القائمة.
    if (!branchSession?.isAdmin && !Boolean(branchSession?.permissions?.canViewReports)) {
      return res.status(403).json({ message: "ليس لديك صلاحية عرض التقارير" });
    }
    // Window the report: only the last N days of rows are loaded and shipped
    // (default 45; days=0 = full history). Whole-history totals still come
    // from SQL aggregates below, so the header numbers stay complete.
    const daysRaw = parseInt(String(req.query.days));
    const days = Number.isFinite(daysRaw) && daysRaw >= 0 ? daysRaw : 45;
    const cutoff = days > 0 ? new Date(Date.now() - days * 24 * 60 * 60 * 1000) : null;

    const [patients, payments, visits, financeTotals, dayCostEntries, branchExpenses, branchDebts] = await Promise.all([
      storage.getPatientsSince(branchId, cutoff),
      storage.getPaymentsByBranchSince(branchId, cutoff),
      storage.getVisitsByBranchSince(branchId, cutoff),
      storage.getBranchFinanceTotals(branchId),
      storage.getCostEntriesByBranchSince(branchId, cutoff),
      storage.getExpenses(branchId, cutoff ? cutoff.toISOString().split("T")[0] : undefined),
      //  «المتبقّي» = «الديون» بفرع القيد (§4.bo).
      storage.getDebtsTotal(branchId),
    ]);

    // Create patient lookup map
    const patientMap = new Map(patients.map((p: Patient) => [p.id, p]));

    // The `patients` list is windowed by REGISTRATION date, but a payment or
    // visit inside the window can belong to an OLDER patient (registered before
    // the cutoff) — that patient would be missing from the map and render as
    // "غير معروف". Backfill every referenced-but-missing patient by id so
    // names always resolve, while keeping the windowing performance win.
    const referencedIds = new Set<number>();
    for (const p of payments) referencedIds.add(p.patientId);
    for (const v of visits) referencedIds.add(v.patientId);
    for (const e of dayCostEntries) referencedIds.add(e.patientId);
    const missingIds = Array.from(referencedIds).filter((id) => id != null && !patientMap.has(id));
    if (missingIds.length > 0) {
      const extra = await storage.getPatientsByIds(missingIds);
      for (const p of extra) patientMap.set(p.id, p);
    }

    // Lifetime paid per referenced patient — powers the "still owed" column
    // next to old-debt payments.
    const paidTotals = await storage.getPaidTotalsByPatientIds(
      Array.from(referencedIds).filter((id) => id != null),
    );

    const patientVisitMap = new Map<number, string>();
    for (const visit of visits) {
      if (!patientVisitMap.has(visit.patientId)) {
        const visitDetail = visit.details || visit.notes || null;
        if (visitDetail) {
          patientVisitMap.set(visit.patientId, visitDetail);
        }
      }
    }
    
    // Define types
    type PaymentDetail = {
      id: number;
      patientId: number;
      patientName: string;
      amount: number;
      notes: string | null;
      date: string;
      patientTotalCost: number;
      paymentTreatmentType: string | null;
      // true = pays for a service created the same day (a cost entry or the
      // patient's registration on that date); false = settles an older debt.
      isForToday: boolean;
      // What the patient still owes right now (lifetime cost − lifetime paid).
      patientRemaining: number;
    };
    
    type PatientDetail = {
      id: number;
      name: string;
      totalCost: number;
      isAmputee: boolean;
      isPhysiotherapy: boolean;
      isMedicalSupport: boolean;
      createdAt: string;
      visitReason: string | null;
    };
    
    type CostEntryDetail = {
      id: number;
      patientId: number;
      patientName: string;
      amount: number;
      source: string;
      notes: string | null;
      date: string;
    };

    // Group payments by date (YYYY-MM-DD)
    const paymentsByDate: Record<string, PaymentDetail[]> = {};

    // Group patients by registration date (for showing new patients)
    const patientsByDate: Record<string, PatientDetail[]> = {};

    // Group dated cost-ledger rows (migration 033) — THE day's التكاليف.
    const costEntriesByDate: Record<string, CostEntryDetail[]> = {};

    type ExpenseDetail = {
      id: number;
      category: string;
      subcategory: string | null;
      description: string | null;
      amount: number;
    };
    // Branch expenses by their user-chosen date (already YYYY-MM-DD).
    const expensesByDate: Record<string, ExpenseDetail[]> = {};
    for (const ex of branchExpenses) {
      const key = String(ex.expenseDate);
      if (!expensesByDate[key]) expensesByDate[key] = [];
      expensesByDate[key].push({
        id: ex.id,
        category: ex.category,
        subcategory: ex.subcategory ?? null,
        description: ex.description ?? null,
        amount: ex.amount,
      });
    }
    
    // Helper function to get local date key (YYYY-MM-DD)
    const getLocalDateKey = (date: Date | string | null): string => {
      if (!date) return 'unknown';
      const d = new Date(date);
      const year = d.getFullYear();
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${year}-${month}-${day}`;
    };
    
    // (patientId, day) pairs that created cost that day — the test for
    // "this payment pays for TODAY's service" vs "settles an old debt".
    const sameDayCost = new Set<string>();
    for (const e of dayCostEntries) {
      if (e.amount > 0) sameDayCost.add(`${e.patientId}|${getLocalDateKey(e.createdAt)}`);
    }

    // Process payments
    for (const payment of payments) {
      const patient = patientMap.get(payment.patientId);
      const dateKey = getLocalDateKey(payment.date);

      if (!paymentsByDate[dateKey]) {
        paymentsByDate[dateKey] = [];
      }

      const isForToday =
        sameDayCost.has(`${payment.patientId}|${dateKey}`) ||
        (patient ? getLocalDateKey(patient.createdAt) === dateKey : false);
      const paidLifetime = paidTotals.get(payment.patientId) ?? 0;

      paymentsByDate[dateKey].push({
        id: payment.id,
        patientId: payment.patientId,
        patientName: patient?.name || 'غير معروف',
        amount: payment.amount,
        notes: payment.notes,
        date: payment.date?.toString() || '',
        patientTotalCost: patient?.totalCost || 0,
        paymentTreatmentType: payment.paymentTreatmentType || null,
        isForToday,
        patientRemaining: Math.max(0, (patient?.totalCost || 0) - paidLifetime),
      });
    }
    
    // Process patients
    for (const patient of patients) {
      const dateKey = getLocalDateKey(patient.createdAt);
      
      if (!patientsByDate[dateKey]) {
        patientsByDate[dateKey] = [];
      }
      
      // Get visit reason from the visits table (details field)
      // Falls back to patient type info if no visit details available
      let visitReason: string | null = patientVisitMap.get(patient.id) || null;
      
      // Fallback to patient type info if no visit details
      if (!visitReason) {
        if (patient.isAmputee) {
          visitReason = patient.amputationSite || patient.prostheticType || null;
        } else if (patient.isPhysiotherapy) {
          visitReason = patient.diseaseType || patient.treatmentType || null;
        } else if (patient.isMedicalSupport) {
          visitReason = patient.supportType || null;
        }
      }
      
      patientsByDate[dateKey].push({
        id: patient.id,
        name: patient.name,
        totalCost: patient.totalCost || 0,
        isAmputee: patient.isAmputee || false,
        isPhysiotherapy: patient.isPhysiotherapy || false,
        isMedicalSupport: patient.isMedicalSupport || false,
        createdAt: patient.createdAt?.toString() || '',
        visitReason
      });
    }
    
    // Process cost-ledger rows
    for (const entry of dayCostEntries) {
      const patient = patientMap.get(entry.patientId);
      const dateKey = getLocalDateKey(entry.createdAt);
      if (!costEntriesByDate[dateKey]) {
        costEntriesByDate[dateKey] = [];
      }
      costEntriesByDate[dateKey].push({
        id: entry.id,
        patientId: entry.patientId,
        patientName: patient?.name || 'غير معروف',
        amount: entry.amount,
        source: entry.source,
        notes: entry.notes,
        date: entry.createdAt?.toString() || '',
      });
    }

    // Get all unique dates and sort (newest first)
    const paymentDates = Object.keys(paymentsByDate);
    const patientDates = Object.keys(patientsByDate);
    const costDates = Object.keys(costEntriesByDate);
    const expenseDates = Object.keys(expensesByDate);
    const allDatesSet = new Set([...paymentDates, ...patientDates, ...costDates, ...expenseDates]);
    const allDates = Array.from(allDatesSet).filter(d => d !== 'unknown').sort((a, b) => b.localeCompare(a));

    // Calculate daily summaries. التكاليف is the day's LEDGER sum — cost
    // actually created that day, on any patient — no longer the current
    // lifetime cost of whoever happened to register that day (which missed
    // same-day costs on old patients and grew retroactively). المتبقي in the
    // UI is therefore an honest (التكاليف − المدفوع) for the same day.
    const dailySummaries = allDates.map(date => {
      const dayPayments = paymentsByDate[date] || [];
      const dayPatients = patientsByDate[date] || [];
      const dayEntries = costEntriesByDate[date] || [];
      const dayExpenses = expensesByDate[date] || [];

      return {
        date,
        payments: dayPayments.sort((a: PaymentDetail, b: PaymentDetail) =>
          new Date(b.date).getTime() - new Date(a.date).getTime()
        ),
        patients: dayPatients,
        costEntries: dayEntries,
        expenses: dayExpenses,
        totalPaid: dayPayments.reduce((acc: number, p: PaymentDetail) => acc + p.amount, 0),
        totalCosts: dayEntries.reduce((acc: number, e: CostEntryDetail) => acc + e.amount, 0),
        totalExpenses: dayExpenses.reduce((acc: number, e: ExpenseDetail) => acc + e.amount, 0),
        patientCount: dayPatients.length,
        paymentCount: dayPayments.length
      };
    });
    
    // Overall totals: whole-history SQL aggregates (NOT just the window).
    res.json({
      branchId,
      days,
      dailySummaries,
      overall: {
        totalCost: financeTotals.totalCost,
        totalPaid: financeTotals.totalPaid,
        remaining: branchDebts,
        totalPatients: financeTotals.totalPatients,
        totalPayments: financeTotals.totalPayments
      }
    });
  });

  // Daily statistics endpoint - supports branchId and date filter
  // Optimized: uses direct SQL queries instead of loading all data into memory
  app.get("/api/reports/daily", isAuthenticated, async (req, res) => {
    try {
      const dateParam = req.query.date as string | undefined;
      // Non-admins always see only their own branch's daily report.
      const filterBranchId = enforceBranchAccess(req) ?? null;

      if (filterBranchId !== null && isNaN(filterBranchId)) {
        return res.status(400).json({ message: "معرف الفرع غير صالح" });
      }
      
      const branches = await storage.getBranches();
      
      const BAGHDAD_OFFSET_MS = 3 * 60 * 60 * 1000;
      let startOfDayUTC: Date;
      let endOfDayUTC: Date;
      if (dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
        const [year, month, day] = dateParam.split('-').map(Number);
        startOfDayUTC = new Date(Date.UTC(year, month - 1, day) - BAGHDAD_OFFSET_MS);
        endOfDayUTC = new Date(Date.UTC(year, month - 1, day + 1) - BAGHDAD_OFFSET_MS);
      } else {
        const baghdadNow = new Date(Date.now() + BAGHDAD_OFFSET_MS);
        const year = baghdadNow.getUTCFullYear();
        const month = baghdadNow.getUTCMonth();
        const day = baghdadNow.getUTCDate();
        startOfDayUTC = new Date(Date.UTC(year, month, day) - BAGHDAD_OFFSET_MS);
        endOfDayUTC = new Date(Date.UTC(year, month, day + 1) - BAGHDAD_OFFSET_MS);
      }
      
      const startTs = startOfDayUTC.toISOString().replace('T', ' ').replace('Z', '');
      const endTs = endOfDayUTC.toISOString().replace('T', ' ').replace('Z', '');
      
      const newPatientsResult = filterBranchId
        ? await db.execute(sql`
            SELECT 
              COUNT(*) as total,
              COUNT(*) FILTER (WHERE ${patientHasServiceAs("patients", "prosthetic")}) as amputees,
              COUNT(*) FILTER (WHERE ${patientHasServiceAs("patients", "physiotherapy")}) as physiotherapy,
              COUNT(*) FILTER (WHERE ${patientHasServiceAs("patients", "medical_support")}) as medical_support
            FROM patients 
            WHERE created_at >= ${startTs}::timestamp AND created_at < ${endTs}::timestamp AND branch_id = ${filterBranchId}
              AND deleted_at IS NULL
          `)
        : await db.execute(sql`
            SELECT 
              COUNT(*) as total,
              COUNT(*) FILTER (WHERE ${patientHasServiceAs("patients", "prosthetic")}) as amputees,
              COUNT(*) FILTER (WHERE ${patientHasServiceAs("patients", "physiotherapy")}) as physiotherapy,
              COUNT(*) FILTER (WHERE ${patientHasServiceAs("patients", "medical_support")}) as medical_support
            FROM patients 
            WHERE created_at >= ${startTs}::timestamp AND created_at < ${endTs}::timestamp
              AND deleted_at IS NULL
          `);
      const newStats = newPatientsResult.rows[0] || { total: 0, amputees: 0, physiotherapy: 0, medical_support: 0 };
      
      const visitsResult = filterBranchId
        ? await db.execute(sql`
            SELECT COUNT(*) as total_visits, COUNT(DISTINCT patient_id) as unique_patients
            FROM visits
            WHERE visit_date >= ${startTs}::timestamp AND visit_date < ${endTs}::timestamp AND branch_id = ${filterBranchId} AND deleted_at IS NULL
              AND ${belongsToActivePatientSql("visits")}
          `)
        : await db.execute(sql`
            SELECT COUNT(*) as total_visits, COUNT(DISTINCT patient_id) as unique_patients
            FROM visits
            WHERE visit_date >= ${startTs}::timestamp AND visit_date < ${endTs}::timestamp AND deleted_at IS NULL
              AND ${belongsToActivePatientSql("visits")}
          `);
      const visitStats = visitsResult.rows[0] || { total_visits: 0, unique_patients: 0 };
      
      const visitingBreakdownResult = filterBranchId
        ? await db.execute(sql`
            SELECT 
              COUNT(DISTINCT v.patient_id) as visiting_patients,
              COUNT(DISTINCT v.patient_id) FILTER (WHERE ${patientHasServiceAs("p", "prosthetic")}) as visiting_amputees,
              COUNT(DISTINCT v.patient_id) FILTER (WHERE ${patientHasServiceAs("p", "physiotherapy")}) as visiting_physiotherapy,
              COUNT(DISTINCT v.patient_id) FILTER (WHERE ${patientHasServiceAs("p", "medical_support")}) as visiting_medical_support
            FROM visits v
            JOIN patients p ON v.patient_id = p.id
            WHERE v.visit_date >= ${startTs}::timestamp AND v.visit_date < ${endTs}::timestamp AND v.branch_id = ${filterBranchId} AND v.deleted_at IS NULL
              AND p.deleted_at IS NULL
          `)
        : await db.execute(sql`
            SELECT
              COUNT(DISTINCT v.patient_id) as visiting_patients,
              COUNT(DISTINCT v.patient_id) FILTER (WHERE ${patientHasServiceAs("p", "prosthetic")}) as visiting_amputees,
              COUNT(DISTINCT v.patient_id) FILTER (WHERE ${patientHasServiceAs("p", "physiotherapy")}) as visiting_physiotherapy,
              COUNT(DISTINCT v.patient_id) FILTER (WHERE ${patientHasServiceAs("p", "medical_support")}) as visiting_medical_support
            FROM visits v
            JOIN patients p ON v.patient_id = p.id
            WHERE v.visit_date >= ${startTs}::timestamp AND v.visit_date < ${endTs}::timestamp AND v.deleted_at IS NULL
              AND p.deleted_at IS NULL
          `);
      const visitingStats = visitingBreakdownResult.rows[0] || { visiting_patients: 0, visiting_amputees: 0, visiting_physiotherapy: 0, visiting_medical_support: 0 };
      
      const branchesToCheck = filterBranchId 
        ? branches.filter(b => b.id === filterBranchId)
        : branches;
      
      const paymentsResult = filterBranchId
        ? await db.execute(sql`
            SELECT branch_id, COALESCE(SUM(amount), 0) as paid
            FROM payments 
            WHERE date >= ${startTs}::timestamp AND date < ${endTs}::timestamp AND branch_id = ${filterBranchId}
              AND ${belongsToActivePatientSql("payments")}
            GROUP BY branch_id
          `)
        : await db.execute(sql`
            SELECT branch_id, COALESCE(SUM(amount), 0) as paid
            FROM payments 
            WHERE date >= ${startTs}::timestamp AND date < ${endTs}::timestamp
              AND ${belongsToActivePatientSql("payments")}
            GROUP BY branch_id
          `);
      
      const paymentsByBranch = new Map<number, number>();
      for (const row of paymentsResult.rows) {
        paymentsByBranch.set(Number(row.branch_id), Number(row.paid));
      }
      
      let todayPaid = 0;
      const branchRevenues: { branchId: number; branchName: string; paid: number }[] = [];
      for (const branch of branchesToCheck) {
        const branchPaid = paymentsByBranch.get(branch.id) || 0;
        todayPaid += branchPaid;
        branchRevenues.push({ branchId: branch.id, branchName: branch.name, paid: branchPaid });
      }
      
      res.json({
        date: startOfDayUTC.toISOString(),
        totalPatients: Number(newStats.total) || 0,
        amputees: Number(newStats.amputees) || 0,
        physiotherapy: Number(newStats.physiotherapy) || 0,
        medicalSupport: Number(newStats.medical_support) || 0,
        newPatients: Number(newStats.total) || 0,
        newAmputees: Number(newStats.amputees) || 0,
        newPhysiotherapy: Number(newStats.physiotherapy) || 0,
        newMedicalSupport: Number(newStats.medical_support) || 0,
        visitingPatients: Number(visitingStats.visiting_patients) || 0,
        visitingAmputees: Number(visitingStats.visiting_amputees) || 0,
        visitingPhysiotherapy: Number(visitingStats.visiting_physiotherapy) || 0,
        visitingMedicalSupport: Number(visitingStats.visiting_medical_support) || 0,
        totalVisits: Number(visitStats.total_visits) || 0,
        paid: mayViewMoney(req) ? todayPaid : 0,
        branchRevenues: mayViewMoney(req) ? branchRevenues : [],
      });
    } catch (error) {
      console.error("Daily stats error:", error);
      res.status(500).json({ message: "خطأ في جلب الإحصائيات اليومية" });
    }
  });

  // Daily patient report (today's visits joined with patients) - Baghdad timezone
  app.get("/api/reports/daily-patient-report", isAuthenticated, async (req, res) => {
    try {
      const BAGHDAD_OFFSET_MS = 3 * 60 * 60 * 1000;
      //  ══ الفترةُ والأقسام (§4.az) ══ `from`/`to` يومان شاملان بتوقيت بغداد، و`date` القديمُ يومٌ واحد؛
      //  و`services` قسمٌ أو قسمان (`null` = الكلّ). جدولُ الزيارات والملخّصُ المالي بالنطاق نفسِه حرفاً.
      const todayBaghdad = new Date(Date.now() + BAGHDAD_OFFSET_MS).toISOString().split("T")[0];
      const range = parseReportRange(req.query as any, todayBaghdad);
      const services = parseReportServices(req.query.services);
      const servicesCsv = services ? services.join(",") : null;
      const dayStartUTC = (d: string, plus = 0) => {
        const [year, month, day] = d.split('-').map(Number);
        return new Date(Date.UTC(year, month - 1, day + plus) - BAGHDAD_OFFSET_MS);
      };
      const startOfDayUTC = dayStartUTC(range.from);
      const endOfDayUTC = dayStartUTC(range.to, 1);
      const startTs = startOfDayUTC.toISOString().replace('T', ' ').replace('Z', '');
      const endTs = endOfDayUTC.toISOString().replace('T', ' ').replace('Z', '');

      // Resolve branch filter: non-admin is locked to their branch; admin may pass ?branchId
      const ctx = getUserContext(req);
      const branchSession = (req.session as any).branchSession;
      const isAdmin = ctx.role === 'admin' || branchSession?.isAdmin;
      const userBranchId = ctx.branchId ?? branchSession?.branchId;

      //  ══ `canViewReports` — كانت محجوبةً في الواجهة فقط (إصلاحٌ
      //  2026-09-02) ═══════════════════════════════════════════════════
      //  عنصرُ «التقرير اليومي للمرضى» في الشريط الجانبيّ يُخفى بهذا
      //  العَلَم نفسِه (`Sidebar.tsx`)، والنقطةُ لم تكن تتحقّق منه إطلاقاً.
      if (!isAdmin && !Boolean(branchSession?.permissions?.canViewReports)) {
        return res.status(403).json({ message: "ليس لديك صلاحية عرض التقارير" });
      }

      let effectiveBranchId: number | null = null;
      if (isAdmin) {
        const qb = req.query.branchId as string | undefined;
        if (qb !== undefined && qb !== '') {
          const parsed = parseInt(qb, 10);
          if (isNaN(parsed)) {
            return res.status(400).json({ message: "معرف الفرع غير صالح" });
          }
          effectiveBranchId = parsed;
        }
      } else {
        if (!userBranchId) {
          return res.status(403).json({ message: "لا يوجد فرع مرتبط بالمستخدم" });
        }
        effectiveBranchId = Number(userBranchId);
      }

      // Optional employee filter (admin only). NOTE: visits table has no employee
      // column in the current schema, so this filter is accepted but matches
      // nothing — employeeId / employeeName remain null in the response.
      let employeeFilterId: number | null = null;
      if (isAdmin && req.query.employeeId && !isNaN(Number(req.query.employeeId))) {
        employeeFilterId = Number(req.query.employeeId);
      } else {
        employeeFilterId = null;
      }

      const result = await db.execute(sql`
        SELECT
          v.id AS "visitId",
          p.id AS "patientId",
          v.visit_date AS "date",
          p.name AS "patientName",
          p.age AS "age",
          p.phone AS "phone",
          p.medical_condition AS "medicalCondition",
          p.is_amputee AS "isAmputee",
          p.is_medical_support AS "isMedicalSupport",
          p.is_physiotherapy AS "isPhysiotherapy",
          p.amputation_site AS "amputationSite",
          p.disease_type AS "diseaseType",
          p.support_type AS "supportType",
          p.injury_type AS "injuryType",
          p.injury_area AS "injuryArea",
          v.details AS "details",
          v.notes AS "notes",
          v.treatment_type AS "treatment",
          pc.case_type AS "caseType",
          b.id AS "branchId",
          b.name AS "branchName",
          u.id AS "employeeId",
          u.display_name AS "employeeName",
          to_char(v.visit_date + interval '3 hours', 'YYYY-MM-DD') AS "baghdadDay"
        FROM visits v
        INNER JOIN patients p ON p.id = v.patient_id
        LEFT  JOIN patient_cases pc ON pc.id = v.case_id
        LEFT  JOIN branches b ON b.id = v.branch_id
        LEFT  JOIN system_users u ON u.id = v.created_by
        WHERE v.visit_date >= ${startTs}::timestamp
          AND v.visit_date <  ${endTs}::timestamp
          AND v.deleted_at IS NULL
          AND p.deleted_at IS NULL
          AND (${effectiveBranchId}::int IS NULL OR v.branch_id = ${effectiveBranchId}::int)
          AND (${employeeFilterId}::int IS NULL OR v.created_by = ${employeeFilterId}::int)
          --  قسمُ الزيارة من خيطها (visits.case_id) — وزيارةٌ بلا قسمٍ لا تُنسَب لقسمٍ بالتخمين.
          AND (${servicesCsv}::text IS NULL OR pc.case_type = ANY(string_to_array(${servicesCsv}::text, ',')))
          --  صفوفُ الشراء والإدارة ليست حضوراً (NON_ATTENDANCE_VISIT_DETAILS) — تبقى في سجلّ زيارات المريض.
          AND COALESCE(v.details, '') <> ALL(string_to_array(${NON_ATTENDANCE_VISIT_DETAILS.join(",")}::text, ','))
        ORDER BY v.visit_date ASC
      `);

      const rows = (result.rows || []).map((r: any) => {
        //  رمزُ القسم (`amputee`…) ليس «مشكلة» — كان يُعرض خاماً بالإنجليزية فيسبق التفصيل. فالنصُّ
        //  الحرُّ القديم وحده يتقدّم، ثمّ التفصيل، ثمّ أقسامُ المريض بالعربية (البند ٣١).
        const problem = patientProblemText(r);
        const actionToday =
          (r.details && String(r.details).trim()) ||
          (r.notes && String(r.notes).trim()) ||
          null;
        return {
          visitId: r.visitId,
          patientId: r.patientId,
          date: r.date,
          patientName: r.patientName,
          age: r.age,
          phone: r.phone,
          problem,
          actionToday,
          //  **«سبب الزيارة»** (طلبُ المالك ٢٠٢٦-١٠-٢٦، §4.fq) — السببُ المكتوب وحده، بلا الملاحظات التي يقع عليها `actionToday`.
          visitReason: visitReasonLabel(r.details, r.caseType),
          treatment: r.treatment,
          //  **قسمُ الزيارة بالعربية** (٢٠٢٦-٠٩-٢٧) — «روبوت» نوعٌ لا قسم، والسؤالُ «مَن أخذ علاجاً
          //  طبيعياً؟» يُجاب بالقسم. من `visits.case_id`، و`null` لزيارةٍ بلا قسم.
          serviceType: r.caseType ? (SPECIALTY_LABELS as Record<string, string>)[r.caseType] ?? null : null,
          notes: r.notes,
          branchId: r.branchId ?? null,
          branchName: r.branchName ?? null,
          employeeId: r.employeeId ?? null,
          employeeName: r.employeeName ?? null,
        };
      });

      // ══ الملخّصُ المالي لليوم ═══════════════════════════════════════
      //  **لا حسابَ يُعاد هنا ولا في صفحة React.** يُنادى مصدرُ الحقيقة
      //  المحاسبي نفسه بنفس اليوم ونفس نطاق الفرع — فرقمُ التقرير اليومي
      //  ورقمُ صفحة المحاسبة يخرجان من دالّةٍ واحدة ولا يفترقان أبداً.
      //
      //  والنطاق مطابقٌ لجدول الزيارات أعلاه حرفاً: `effectiveBranchId`
      //  نفسها، و`dateParam` نفسه (أو يومُ بغداد الحالي حين يُترك فارغاً).
      const reportDay = range.from;

      //  **والمال محجوبٌ بنفس بوّابته القائمة.** جدولُ الزيارات نقطةٌ يقرأها
      //  كلُّ موظّف (`isAuthenticated`)، فإلحاقُ المال بها بلا شرطٍ كان
      //  سيفتح أرقامَ الأقسام للاستقبال — ولخبير الأطراف المحجوب مالياً في
      //  كلّ النظام — من بابٍ خلفيّ. فالشرطُ هو شرطُ صفحة المحاسبة عينُه
      //  (`canManageAccounting`)، ولا دورَ جديدٌ يُخترع هنا. ومَن لا يملكه
      //  يأخذ `financial: null` ويبقى جدولُ زياراته كما كان بلا نقصان.
      const canSeeMoney = Boolean(isAdmin || branchSession?.permissions?.canManageAccounting);

      //  **بحدود يوم بغداد** — نفسِ حدود جدول الزيارات أعلاه بالضبط. ولو
      //  حُسب بـUTC لاختلف النطاقان ثلاثَ ساعات، فظهرت زيارةٌ بلا مالها.
      const acct = canSeeMoney
        ? await storage.getAccountingSummary(
            effectiveBranchId ?? undefined, range.from, range.to, { baghdadDays: true },
          )
        : null;
      //  مالُ الأقسام المختارة — جمعٌ من أرقام المصدر نفسِه لا حسابٌ ثانٍ.
      const scoped = acct && services
        ? scopeDepartmentMoney(services, acct.byDepartment, acct.expensesBySection)
        : null;

      //  ══ التفصيلُ اليوميّ (§4.az) ══ لفترةٍ من أكثر من يوم: صفٌّ لكلّ يوم ثمّ مجموعُها. المالُ من
      //  `getAccountingSummary` ليومٍ واحد بحدود بغداد (للمخوَّل وحده)، وعددُ الزيارات من الجدول أعلاه بنطاقه نفسِه.
      //  المرضى الذين حضروا في الفترة — كلُّ مريضٍ مرّة.
      const patientsCount = new Set(((result.rows || []) as any[]).map((r) => Number(r.patientId))).size;

      //  ══ بعد الفحص: فُحصوا · باشروا · لم يباشروا (§4.az، قرارُ المالك ٢٠٢٦-١٠-٠١) ══
      //  «فُحصوا»: معاينةٌ موقّعةٌ غيرُ ملغاة داخل الفترة. «باشروا»: **يومُ المباشرة داخل الفترة** — أوّلُ دفعةٍ بعد الفحص على
      //  حالةٍ من قسم المعاينة (مبلغٌ موجب، أو جلساتٌ مجّانية — «المجاني يُعدّ باشر»)، **لا يومُ الفحص**: فتقريرُ يومٍ مضى لا
      //  يتغيّر حين يدفع المريضُ لاحقاً. «لم يباشروا»: فُحصوا في الفترة ولم يباشروا حتى نهايتها. بالفرع والأقسام المختارة.
      const examRows = await db.execute(sql`
        WITH ex AS (
          SELECT e.id, e.patient_id, e.case_type, e.signed_at,
                 date_trunc('day', (e.signed_at AT TIME ZONE 'UTC') + interval '3 hours') - interval '3 hours' AS exam_day
            FROM medical_exams e
            JOIN patients p ON p.id = e.patient_id AND p.deleted_at IS NULL
           WHERE NOT EXISTS (SELECT 1 FROM medical_exam_cancellations c WHERE c.exam_id = e.id)
             AND (${effectiveBranchId}::int IS NULL OR e.branch_id = ${effectiveBranchId}::int)
             AND (${servicesCsv}::text IS NULL OR e.case_type = ANY(string_to_array(${servicesCsv}::text, ',')))
             AND e.signed_at < (${endTs}::timestamp AT TIME ZONE 'UTC')
        ),
        st AS (
          SELECT ex.patient_id, ex.signed_at,
                 (SELECT MIN(y.date) FROM payments y JOIN patient_cases pc ON pc.id = y.case_id
                   WHERE y.patient_id = ex.patient_id AND pc.case_type = ex.case_type
                     AND (y.amount > 0 OR y.is_free_sessions = true)
                     AND y.date >= ex.exam_day
                     AND (${effectiveBranchId}::int IS NULL OR y.branch_id = ${effectiveBranchId}::int)) AS started_at
            FROM ex
        )
        SELECT
          (SELECT COUNT(DISTINCT patient_id) FROM st
            WHERE signed_at >= (${startTs}::timestamp AT TIME ZONE 'UTC'))::int AS examined,
          (SELECT COUNT(DISTINCT patient_id) FROM st
            WHERE started_at >= ${startTs}::timestamp AND started_at < ${endTs}::timestamp)::int AS started,
          (SELECT COUNT(DISTINCT patient_id) FROM st
            WHERE signed_at >= (${startTs}::timestamp AT TIME ZONE 'UTC')
              AND (started_at IS NULL OR started_at >= ${endTs}::timestamp))::int AS not_started`);
      const er = ((examRows as any).rows ?? [])[0] ?? {};
      const afterExam = { examined: Number(er.examined) || 0, started: Number(er.started) || 0, notStarted: Number(er.not_started) || 0 };
      let daily: { days: DailyRow[]; total: Omit<DailyRow, "day">; withMoney: boolean } | { tooLong: true; maxDays: number } | null = null;
      if (range.from !== range.to) {
        const days = enumerateReportDays(range.from, range.to);
        if (days.length > MAX_DAILY_BREAKDOWN_DAYS) {
          daily = { tooLong: true, maxDays: MAX_DAILY_BREAKDOWN_DAYS };
        } else {
          const visitsByDay = new Map<string, number>();
          const patientsByDay = new Map<string, Set<number>>();
          for (const r of (result.rows || []) as any[]) {
            visitsByDay.set(r.baghdadDay, (visitsByDay.get(r.baghdadDay) ?? 0) + 1);
            if (!patientsByDay.has(r.baghdadDay)) patientsByDay.set(r.baghdadDay, new Set());
            patientsByDay.get(r.baghdadDay)!.add(Number(r.patientId));
          }
          const out: DailyRow[] = [];
          //  دفعاتٌ من خمسة أيام — لا تُغرَق الاتصالاتُ بفترةٍ طويلة.
          for (let i = 0; i < days.length; i += 5) {
            const chunk = await Promise.all(days.slice(i, i + 5).map(async (day) => {
              const visits = visitsByDay.get(day) ?? 0;
              const patients = patientsByDay.get(day)?.size ?? 0;
              if (!canSeeMoney) return { day, visits, patients };
              const a = await storage.getAccountingSummary(effectiveBranchId ?? undefined, day, day, { baghdadDays: true });
              return { day, visits, patients, ...dayMoney(a, services) };
            }));
            out.push(...chunk);
          }
          daily = { days: out, total: sumDailyRows(out, canSeeMoney, patientsCount), withMoney: canSeeMoney };
        }
      }

      res.json({
        date: reportDay,
        from: range.from,
        to: range.to,
        services,
        branchId: effectiveBranchId,
        visits: rows,
        patientsCount,
        afterExam,
        daily,
        //  **المقبوض والمبيعات منفصلان** ولا يُسمَّيان «وارداً» معاً:
        //  `paid` نقدٌ وصل، و`revenue` كلفةٌ قُيِّدت. وخلطُهما هو العطبُ
        //  الذي جاء هذا التقسيم يصلحه.
        financial: acct ? {
          byDepartment: acct.byDepartment,
          rollups: acct.rollups,
          expenses: acct.totalExpenses,
          //  الصافي النقدي — نفس تعريف صفحة المحاسبة.
          netCash: acct.rollups.grandTotal.paid - acct.totalExpenses,
          //  للاختيار الجزئيّ وحده: مجموعُه ومصاريفُه وصافيه (`null` حين لا تنفصل المصاريف).
          scoped,
        } : null,
      });
    } catch (error) {
      console.error("Daily patient report error:", error);
      res.status(500).json({ message: "خطأ في جلب تقرير المرضى اليومي" });
    }
  });

  // Custom Stats API endpoints
  app.get("/api/custom-stats", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const branchId = branchSession?.branchId;
    const isAdmin = branchSession?.isAdmin;
    
    // Admin sees all, staff sees their branch + global
    const stats = isAdmin 
      ? await storage.getCustomStats()
      : await storage.getCustomStats(branchId, true);
    
    res.json(stats);
  });

  app.get("/api/custom-stats/:id", isAuthenticated, async (req: any, res) => {
    const id = parseInt(req.params.id);
    const stat = await storage.getCustomStat(id);
    if (!stat) {
      return res.status(404).json({ error: "الحقل الإحصائي غير موجود" });
    }
    res.json(stat);
  });

  app.post("/api/custom-stats", isAuthenticated, async (req: any, res) => {
    try {
      const branchSession = (req.session as any).branchSession;
      const isAdmin = branchSession?.isAdmin;
      const userBranchId = branchSession?.branchId;
      const user = req.user;
      
      const data = insertCustomStatSchema.parse({
        ...req.body,
        createdBy: user?.id || "unknown"
      });
      
      // Staff can only create stats for their branch
      if (!isAdmin) {
        data.branchId = userBranchId;
        data.isGlobal = false;
      }
      
      // If admin creates a global stat, set isGlobal to true and branchId to null
      if (isAdmin && data.isGlobal) {
        data.branchId = null;
      }
      
      const stat = await storage.createCustomStat(data);
      res.json(stat);
    } catch (error: any) {
      res.status(400).json({ error: error.message || "خطأ في إنشاء الحقل الإحصائي" });
    }
  });

  app.put("/api/custom-stats/:id", isAuthenticated, async (req: any, res) => {
    try {
      const id = parseInt(req.params.id);
      const branchSession = (req.session as any).branchSession;
      const isAdmin = branchSession?.isAdmin;
      const userBranchId = branchSession?.branchId;
      
      const existingStat = await storage.getCustomStat(id);
      if (!existingStat) {
        return res.status(404).json({ error: "الحقل الإحصائي غير موجود" });
      }
      
      // Staff can only edit their branch stats
      if (!isAdmin && existingStat.branchId !== userBranchId) {
        return res.status(403).json({ error: "ليس لديك صلاحية لتعديل هذا الحقل" });
      }
      
      const updates = { ...req.body };
      
      // Staff cannot make stats global
      if (!isAdmin) {
        updates.isGlobal = false;
        updates.branchId = userBranchId;
      }
      
      const stat = await storage.updateCustomStat(id, updates);
      res.json(stat);
    } catch (error: any) {
      res.status(400).json({ error: error.message || "خطأ في تحديث الحقل الإحصائي" });
    }
  });

  app.delete("/api/custom-stats/:id", isAuthenticated, async (req: any, res) => {
    const id = parseInt(req.params.id);
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const userBranchId = branchSession?.branchId;
    
    const existingStat = await storage.getCustomStat(id);
    if (!existingStat) {
      return res.status(404).json({ error: "الحقل الإحصائي غير موجود" });
    }
    
    // Staff can only delete their branch stats
    if (!isAdmin && existingStat.branchId !== userBranchId) {
      return res.status(403).json({ error: "ليس لديك صلاحية لحذف هذا الحقل" });
    }
    
    // Staff cannot delete global stats
    if (!isAdmin && existingStat.isGlobal) {
      return res.status(403).json({ error: "لا يمكنك حذف الحقول العامة" });
    }
    
    await storage.deleteCustomStat(id);
    res.json({ success: true });
  });

  // Endpoint to calculate custom stat value
  app.get("/api/custom-stats/:id/calculate", isAuthenticated, async (req: any, res) => {
    const id = parseInt(req.params.id);
    const stat = await storage.getCustomStat(id);
    if (!stat) {
      return res.status(404).json({ error: "الحقل الإحصائي غير موجود" });
    }
    
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const userBranchId = branchSession?.branchId;
    //  ══ غيرُ المسؤول يحسب على فرعه النشط وحده، والمجموعُ مالٌ لا يُحسَب إلّا لمن يرى الدفعات (§4.bo) ══
    //  كان الحقلُ العامّ يُحسَب على كلّ الفروع لأيّ مستخدم، و«المجموع» يعيد مالاً للطبيب والخبير.
    if (!isAdmin && stat.statType === "sum" && !mayViewMoney(req)) {
      return res.status(403).json({ error: "غير مصرح لك بعرض المبالغ" });
    }
    const targetBranchId = !isAdmin ? (userBranchId ?? -1) : stat.isGlobal ? null : (stat.branchId || userBranchId);
    
    // Get patients for calculation
    let patients = await storage.getPatients(targetBranchId || undefined);
    
    // Apply filter if specified
    if (stat.filterField && stat.filterValue) {
      patients = patients.filter((p: any) => {
        const fieldValue = p[stat.filterField!];
        if (typeof fieldValue === "boolean") {
          return fieldValue === (stat.filterValue === "true");
        }
        return fieldValue === stat.filterValue;
      });
    }
    
    let value = 0;
    const allPatients = await storage.getPatients(targetBranchId || undefined);
    
    switch (stat.statType) {
      case "count":
        value = patients.length;
        break;
      case "sum":
        if (stat.category === "payments") {
          // Sum all payments for filtered patients
          let totalAmount = 0;
          for (const patient of patients) {
            const payments = await storage.getPaymentsByPatientId(patient.id);
            totalAmount += payments.reduce((sum, p) => sum + (p.amount || 0), 0);
          }
          value = totalAmount;
        } else {
          value = patients.reduce((sum, p) => sum + (p.totalCost || 0), 0);
        }
        break;
      case "percentage":
        value = allPatients.length > 0 ? Math.round((patients.length / allPatients.length) * 100) : 0;
        break;
      case "average":
        if (patients.length > 0) {
          const total = patients.reduce((sum, p) => sum + (parseInt(p.age) || 0), 0);
          value = Math.round(total / patients.length);
        }
        break;
    }
    
    res.json({ 
      stat,
      value,
      count: patients.length,
      totalCount: allPatients.length
    });
  });

  // ================== ACCOUNTING SYSTEM ROUTES ==================

  // Expenses CRUD - admins manage; users with canManageAccounting can view + add
  app.get("/api/expenses", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting || branchSession?.permissions?.canAddExpenses;

    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك بالوصول للمصروفات" });
    }

    const { startDate, endDate } = req.query;
    const branchId = enforceBranchAccess(req);
    const expenses = await storage.getExpenses(
      branchId,
      startDate as string,
      endDate as string
    );
    res.json(expenses);
  });

  // ---- custom expense categories (admin-managed) ----------------------------
  // Anyone with accounting/expense access reads them (to fill the picker);
  // only the general admin creates/removes. The category is stored on the
  // expense as free text, so removing a category never touches past records.
  app.get("/api/expense-categories", isAuthenticated, async (req: any, res) => {
    const s = (req.session as any).branchSession;
    const canRead = s?.isAdmin || s?.permissions?.canManageAccounting || s?.permissions?.canAddExpenses;
    if (!canRead) return res.status(403).json({ error: "غير مصرح" });
    const rows = await db.select().from(expenseCategories)
      .where(eq(expenseCategories.isActive, true))
      .orderBy(desc(expenseCategories.createdAt));
    // Non-admins only see all-branch categories + their own branches'.
    const allowed = accessibleBranchesFor(req);
    const visible = allowed === null ? rows
      : rows.filter((r) => r.branchId == null || allowed.includes(r.branchId));
    res.json(visible);
  });

  app.post("/api/expense-categories", isAuthenticated, async (req: any, res) => {
    const s = (req.session as any).branchSession;
    if (!s?.isAdmin) return res.status(403).json({ error: "إضافة التصنيفات للمدير العام حصراً" });
    const label = String(req.body?.label || "").trim();
    if (!label) return res.status(400).json({ error: "اسم التصنيف مطلوب" });
    const branchId = req.body?.branchId != null ? Number(req.body.branchId) : null;
    const color = typeof req.body?.color === "string" ? req.body.color : null;
    try {
      const [row] = await db.insert(expenseCategories)
        .values({ label, branchId, color, createdBy: s?.userId ?? null })
        .onConflictDoNothing()
        .returning();
      if (!row) {
        // Re-activate a previously-removed same-name category instead of erroring.
        const [existing] = await db.update(expenseCategories)
          .set({ isActive: true })
          .where(and(eq(expenseCategories.label, label), branchId == null ? isNull(expenseCategories.branchId) : eq(expenseCategories.branchId, branchId)))
          .returning();
        return res.json(existing);
      }
      res.status(201).json(row);
    } catch (err: any) {
      res.status(400).json({ error: "تعذّرت الإضافة" });
    }
  });

  app.delete("/api/expense-categories/:id", isAuthenticated, async (req: any, res) => {
    const s = (req.session as any).branchSession;
    if (!s?.isAdmin) return res.status(403).json({ error: "حذف التصنيفات للمدير العام حصراً" });
    const id = Number(req.params.id);
    // Soft-remove: keep past expenses' category text intact.
    await db.update(expenseCategories).set({ isActive: false }).where(eq(expenseCategories.id, id));
    res.json({ ok: true });
  });

  app.get("/api/expenses/:id", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting || branchSession?.permissions?.canAddExpenses;

    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك بالوصول للمصروفات" });
    }

    const id = parseInt(req.params.id);
    const expense = await storage.getExpense(id);
    if (!expense) {
      return res.status(404).json({ error: "المصروف غير موجود" });
    }
    // Branch isolation (mirrors PUT/DELETE): a non-admin — including the
    // narrow expenses-only tier — must not read another branch's expenses
    // by iterating ids.
    const allowedExp = accessibleBranchesFor(req);
    if (allowedExp !== null && !allowedExp.includes(expense.branchId)) {
      return res.status(403).json({ error: "غير مصرح لك بمصروفات هذا الفرع" });
    }
    res.json(expense);
  });

  app.post("/api/expenses", isAuthenticated, async (req: any, res) => {
    try {
      const branchSession = (req.session as any).branchSession;
      const isAdmin = branchSession?.isAdmin;
      const canAdd = isAdmin || branchSession?.permissions?.canManageAccounting || branchSession?.permissions?.canAddExpenses;
      const user = req.user;
      const userId = branchSession?.userId ?? null;
      const userName = branchSession?.displayName ?? null;

      if (!canAdd) {
        return res.status(403).json({ error: "غير مصرح لك بإضافة مصروفات" });
      }

      // Non-admins cannot file an expense against any branch other than
      // their own — even if the client sends a different branchId in the
      // body. Pin it server-side BEFORE the schema parse so the validator
      // sees the corrected value.
      // createdBy: prefer branchSession.userId (system_users.id, stable
      // and joinable) over user.claims.sub (OIDC subject, often absent
      // in this app). Fall back to "unknown" so older rows still parse.
      const createdByValue = branchSession?.userId
        ? String(branchSession.userId)
        : user?.claims?.sub || "unknown";
      const enforcedBody = { ...req.body, createdBy: createdByValue };
      if (!isAdmin && branchSession?.branchId) {
        enforcedBody.branchId = branchSession.branchId;
      }
      const data = insertExpenseSchema.parse(enforcedBody);

      // Section (revenue stream) is required on every new expense so the
      // per-department reports never carry a blank bucket. Must be one of the
      // three known values.
      if (!data.section || !EXPENSE_SECTIONS.includes(data.section as any)) {
        return res.status(400).json({
          error: "يجب اختيار القسم: الأطراف والمساند، أو العلاج الطبيعي، أو مشترك",
        });
      }

      // Subcategory is required when category is "other" — otherwise an
      // accountant could file an expense as "أخرى" with no further detail
      // and lose visibility on what it actually was.
      if (data.category === "other" && !data.subcategory?.trim()) {
        return res.status(400).json({
          error: "عند اختيار فئة 'أخرى'، يجب كتابة تصنيف فرعي يوضّح طبيعة المصروف",
        });
      }

      //  بابا «رواتب» و«إيجارات» تقاعدا (قرارُ المالك ٢٠٢٦-١٠-١١، §4.dj) — وبابا القاصتين لا يُكتبان قبل يوم بدايتهما.
      if (RETIRED_EXPENSE_CATEGORIES.includes(data.category)) return res.status(400).json({ error: RETIRED_CATEGORY_ERROR });
      const reserveCat = reserveOfCategory(data.category);
      if (reserveCat && String(data.expenseDate) < RESERVES_START) {
        return res.status(400).json({ error: `«${RESERVE_LABELS[reserveCat].category}» تبدأ من ${RESERVES_START} — اختر باباً آخر لما قبله` });
      }

      const expense = await storage.createExpense(data);

      // تلقائي: إنشاء قيد محاسبي مزدوج للمصروف
      await createJournalForExpense(expense, userId);
      await logAudit({
        entityType: "expense",
        entityId: expense.id,
        action: "create",
        userId, userName,
        branchId: expense.branchId,
        newValues: expense,
        ipAddress: req.ip ?? null,
        userAgent: req.get("user-agent") ?? null,
      });

      res.json(expense);
    } catch (error: any) {
      res.status(400).json({ error: error.message || "خطأ في إنشاء المصروف" });
    }
  });

  app.put("/api/expenses/:id", isAuthenticated, async (req: any, res) => {
    try {
      const branchSession = (req.session as any).branchSession;
      const isAdmin = branchSession?.isAdmin;
      // Anyone with accounting management permission can edit. That
      // covers admin (always) and any user carrying canManageAccounting on
      // their own row — branch_manager included; no role grants this
      // implicitly since the 2026-09-01 fix, so branch managers need the
      // flag set explicitly like everyone else.
      const userId = branchSession?.userId ?? null;
      const userName = branchSession?.displayName ?? null;

      //  **تعديلُ المصروف للمسؤول وحده، أو بطلب تصحيحٍ يعتمده** (قرارُ المالك ٢٠٢٦-١٠-٠٧، §4.ce) — كان لصاحب «إدارة المحاسبة».
      if (!isAdmin) {
        return res.status(403).json({ error: "تعديلُ المصروف للمسؤول وحده — قدّم «طلب تصحيح» يعتمده" });
      }

      const id = parseInt(req.params.id);
      const existingExpense = await storage.getExpense(id);
      if (!existingExpense) {
        return res.status(404).json({ error: "المصروف غير موجود" });
      }

      // Branch isolation: anyone non-admin can only edit records in
      // their own branch. Even with the right permission flag, the
      // server enforces scope.
      if (!isAdmin && branchSession?.branchId && existingExpense.branchId !== branchSession.branchId) {
        return res.status(403).json({ error: "لا يمكنك تعديل مصروف من فرع آخر" });
      }
      if (isAutoHospitalRow(existingExpense)) return res.status(400).json({ error: HOSPITAL_AUTO_ERROR });

      // Same "other → subcategory required" rule as on create.
      const effectiveCategory = req.body.category ?? existingExpense.category;
      const effectiveSubcategory = (req.body.subcategory ?? existingExpense.subcategory)?.trim();
      if (effectiveCategory === "other" && !effectiveSubcategory) {
        return res.status(400).json({
          error: "عند اختيار فئة 'أخرى'، يجب كتابة تصنيف فرعي يوضّح طبيعة المصروف",
        });
      }

      //  لا يُنقَل مصروفٌ إلى بابٍ متقاعد (§4.dj) — والمكتوبُ به قبلُ يُعدَّل كما هو. ولا بابُ قاصةٍ قبل يوم بدايتها.
      if (req.body.category !== undefined && req.body.category !== existingExpense.category
        && RETIRED_EXPENSE_CATEGORIES.includes(req.body.category)) {
        return res.status(400).json({ error: RETIRED_CATEGORY_ERROR });
      }
      const reserveCat = reserveOfCategory(effectiveCategory);
      if (reserveCat && String(req.body.expenseDate ?? existingExpense.expenseDate) < RESERVES_START) {
        return res.status(400).json({ error: `«${RESERVE_LABELS[reserveCat].category}» تبدأ من ${RESERVES_START} — اختر باباً آخر لما قبله` });
      }

      // If the edit touches the section, it must stay one of the known values.
      // Editing other fields on a legacy row (section still NULL) is allowed.
      if (req.body.section !== undefined && req.body.section !== null &&
          !EXPENSE_SECTIONS.includes(req.body.section)) {
        return res.status(400).json({ error: "قسم غير صالح" });
      }

      //  §4.hg — الوصفُ يعود من الواجهة بأرقامٍ لاتينية: ما لم يتغيّر إلّا شكلُ أرقامه لا يُكتب (فبصمةُ ورقة الدفتر المطبوعة لا تتغيّر به).
      if (req.body && typeof req.body === "object") dropDigitOnlyChanges(req.body, existingExpense as any);
      const expense = await storage.updateExpense(id, req.body);

      // عكس القيد القديم وإنشاء قيد جديد (لحماية سلامة الدفاتر)
      if (expense) {
        await reverseJournalForSource("expense", id, userId, "تعديل المصروف");
        await createJournalForExpense(expense, userId);
      }
      await logAudit({
        entityType: "expense",
        entityId: id,
        action: "update",
        userId, userName,
        branchId: existingExpense.branchId,
        oldValues: existingExpense,
        newValues: expense,
        ipAddress: req.ip ?? null,
        userAgent: req.get("user-agent") ?? null,
      });

      res.json(expense);
    } catch (error: any) {
      res.status(400).json({ error: error.message || "خطأ في تحديث المصروف" });
    }
  });

  app.delete("/api/expenses/:id", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const userId = branchSession?.userId ?? null;
    const userName = branchSession?.displayName ?? null;

    //  **حذفُ المصروف للمسؤول وحده، أو بطلب تصحيحٍ يعتمده** (§4.ce).
    if (!isAdmin) {
      return res.status(403).json({ error: "حذفُ المصروف للمسؤول وحده — قدّم «طلب تصحيح» يعتمده" });
    }

    const id = parseInt(req.params.id);
    const existingExpense = await storage.getExpense(id);
    if (!existingExpense) {
      return res.status(404).json({ error: "المصروف غير موجود" });
    }

    // Branch isolation for branch_manager.
    if (!isAdmin && branchSession?.branchId && existingExpense.branchId !== branchSession.branchId) {
      return res.status(403).json({ error: "لا يمكنك حذف مصروف من فرع آخر" });
    }
    if (isAutoHospitalRow(existingExpense)) return res.status(400).json({ error: HOSPITAL_AUTO_ERROR });

    // عكس القيد قبل الحذف
    await reverseJournalForSource("expense", id, userId, "حذف المصروف");
    await logAudit({
      entityType: "expense",
      entityId: id,
      action: "delete",
      userId, userName,
      branchId: existingExpense.branchId,
      oldValues: existingExpense,
      ipAddress: req.ip ?? null,
      userAgent: req.get("user-agent") ?? null,
    });
    await storage.deleteExpense(id);
    res.json({ success: true });
  });

  // Returns the distinct subcategories that have already been used for a given
  // category in the current user's accessible branch(es). Powers the
  // autocomplete on the expense form so accountants build a self-organising
  // taxonomy under "أخرى" (and any other category) instead of typos that
  // fragment the same intent across many almost-identical labels.
  app.get("/api/expenses/subcategories", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting || branchSession?.permissions?.canAddExpenses;
    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك" });
    }
    const category = (req.query.category as string | undefined)?.trim();
    if (!category) {
      return res.status(400).json({ error: "يجب تحديد الفئة" });
    }
    const branchId = enforceBranchAccess(req);
    const list = await storage.getExpenseSubcategories(category, branchId);
    res.json(list);
  });

  app.get("/api/expenses/by-category/summary", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting || branchSession?.permissions?.canAddExpenses;

    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك بالوصول للمصروفات" });
    }

    const { startDate, endDate } = req.query;
    const branchId = enforceBranchAccess(req);
    const summary = await storage.getExpensesByCategory(
      branchId,
      startDate as string,
      endDate as string
    );
    res.json(summary);
  });

  // Installment Plans CRUD - Admin only
  app.get("/api/installment-plans", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    
    if (!isAdmin) {
      return res.status(403).json({ error: "غير مصرح لك بالوصول لخطط التقسيط" });
    }
    
    const { branchId } = req.query;
    const plans = await storage.getInstallmentPlans(branchId ? parseInt(branchId) : undefined);
    res.json(plans);
  });

  app.get("/api/installment-plans/patient/:patientId", isAuthenticated, async (req: any, res) => {
    //  للمسؤول العامّ وحده كقائمتها (§4.bo) — كانت تُقرأ لأيّ مستخدمٍ مسجَّل بأيّ معرّف.
    if (!(req.session as any)?.branchSession?.isAdmin) {
      return res.status(403).json({ error: "غير مصرح لك بالوصول لخطط التقسيط" });
    }
    const patientId = parseInt(req.params.patientId);
    const plans = await storage.getInstallmentPlansByPatient(patientId);
    res.json(plans);
  });

  app.get("/api/installment-plans/:id", isAuthenticated, async (req: any, res) => {
    //  للمسؤول العامّ وحده كقائمتها (§4.bo) — كانت تُقرأ لأيّ مستخدمٍ مسجَّل بأيّ معرّف.
    if (!(req.session as any)?.branchSession?.isAdmin) {
      return res.status(403).json({ error: "غير مصرح لك بالوصول لخطط التقسيط" });
    }
    const id = parseInt(req.params.id);
    const plan = await storage.getInstallmentPlan(id);
    if (!plan) {
      return res.status(404).json({ error: "خطة التقسيط غير موجودة" });
    }
    res.json(plan);
  });

  app.post("/api/installment-plans", isAuthenticated, async (req: any, res) => {
    try {
      const branchSession = (req.session as any).branchSession;
      const isAdmin = branchSession?.isAdmin;
      const user = req.user;
      
      if (!isAdmin) {
        return res.status(403).json({ error: "غير مصرح لك بإنشاء خطط التقسيط" });
      }
      
      const data = insertInstallmentPlanSchema.parse({
        ...req.body,
        createdBy: user?.claims?.sub || "unknown"
      });
      
      const plan = await storage.createInstallmentPlan(data);
      res.json(plan);
    } catch (error: any) {
      res.status(400).json({ error: error.message || "خطأ في إنشاء خطة التقسيط" });
    }
  });

  app.put("/api/installment-plans/:id", isAuthenticated, async (req: any, res) => {
    try {
      const branchSession = (req.session as any).branchSession;
      const isAdmin = branchSession?.isAdmin;
      
      if (!isAdmin) {
        return res.status(403).json({ error: "غير مصرح لك بتعديل خطط التقسيط" });
      }
      
      const id = parseInt(req.params.id);
      const existingPlan = await storage.getInstallmentPlan(id);
      if (!existingPlan) {
        return res.status(404).json({ error: "خطة التقسيط غير موجودة" });
      }
      
      const plan = await storage.updateInstallmentPlan(id, req.body);
      res.json(plan);
    } catch (error: any) {
      res.status(400).json({ error: error.message || "خطأ في تحديث خطة التقسيط" });
    }
  });

  app.delete("/api/installment-plans/:id", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    
    if (!isAdmin) {
      return res.status(403).json({ error: "غير مصرح لك بحذف خطط التقسيط" });
    }
    
    const id = parseInt(req.params.id);
    const existingPlan = await storage.getInstallmentPlan(id);
    if (!existingPlan) {
      return res.status(404).json({ error: "خطة التقسيط غير موجودة" });
    }
    
    await storage.deleteInstallmentPlan(id);
    res.json({ success: true });
  });

  // Visits by Treatment Type
  app.get("/api/statistics/visits-by-treatment", isAuthenticated, async (req: any, res) => {
    try {
      //  ══ `canViewReports` — كانت محجوبةً في الواجهة فقط (إصلاحٌ
      //  2026-09-02) ═══════════════════════════════════════════════════
      //  عنصرُ «الإحصائيات» في الشريط الجانبيّ يُخفى بهذا العَلَم نفسِه
      //  (`Sidebar.tsx`)، والنقطةُ (حصريّةٌ لصفحة الإحصائيات — لا تشاركها
      //  المحاسبة) لم تكن تتحقّق منه إطلاقاً.
      const branchSessionForStats = (req.session as any)?.branchSession;
      if (!branchSessionForStats?.isAdmin && !Boolean(branchSessionForStats?.permissions?.canViewReports)) {
        return res.status(403).json({ message: "ليس لديك صلاحية عرض الإحصائيات" });
      }
      const branchId = enforceBranchAccess(req);
      const allVisits = await storage.getAllVisits(branchId);

      const treatmentMap: Record<string, number> = {};

      for (const visit of allVisits) {
        const treatmentType = (visit as any).treatmentType;
        if (!treatmentType) {
          treatmentMap["غير محدد"] = (treatmentMap["غير محدد"] || 0) + 1;
        } else {
          const types = treatmentType.split(",").map((t: string) => t.trim()).filter(Boolean);
          for (const type of types) {
            treatmentMap[type] = (treatmentMap[type] || 0) + 1;
          }
        }
      }

      const result = Object.entries(treatmentMap).map(([treatmentType, count]) => ({
        treatmentType,
        count,
      }));

      res.json(result);
    } catch (error) {
      console.error("Error fetching visits by treatment:", error);
      res.status(500).json({ error: "خطأ في جلب البيانات" });
    }
  });

  // Revenue by Treatment Type
  app.get("/api/statistics/revenue-by-treatment", isAuthenticated, async (req: any, res) => {
    try {
      //  ══ `canViewReports` **أو** `canManageAccounting` (إصلاحٌ
      //  2026-09-02) ═══════════════════════════════════════════════════
      //  هذه النقطةُ الوحيدةُ من ثلاثيّ الإحصاءات تُستهلَك من صفحتين
      //  مختلفتين: «الإحصائيات» (`Statistics.tsx`، عَلَمُها `canViewReports`)
      //  **و**«المحاسبة» (`AccountingRevenueByTreatment` في
      //  `Accounting.tsx`، عَلَمُها الأصرم `canManageAccounting`). فحصٌ
      //  بعَلَمٍ واحد كان سيحجب أحدَ الجمهورين المشروعين عن نقطةٍ يحتاجها
      //  فعلاً — لا «إضعافَ» حراسةٍ محاسبية أصرم (لا وجودَ لها هنا أصلاً؛
      //  كانت هذه النقطةُ بلا أيّ فحصِ عَلَمٍ قبل اليوم)، بل توسيعٌ يشمل
      //  الجمهورين معاً بلا حرمان أيٍّ منهما.
      const branchSessionForStats = (req.session as any)?.branchSession;
      const canReadRevenueByTreatment =
        branchSessionForStats?.isAdmin
        || Boolean(branchSessionForStats?.permissions?.canViewReports)
        || Boolean(branchSessionForStats?.permissions?.canManageAccounting);
      if (!canReadRevenueByTreatment) {
        return res.status(403).json({ message: "ليس لديك صلاحية عرض هذه البيانات" });
      }
      const branchId = enforceBranchAccess(req);
      const allPayments = await storage.getAllPayments(branchId);

      // Display-time inference + canonicalisation. Each payment carries
      // either an explicit treatment string (sometimes a sub-type like
      // "روبوت" or "أبر صينية") or nothing at all. We:
      //   1. Infer from the patient's clinical flags when missing.
      //   2. Canonicalise sub-types into one of three top-level buckets
      //      (طرف صناعي / علاج طبيعي / مساند طبية) so the pie chart
      //      shows clinical categories, not a flat mix of categories
      //      and sub-types of physiotherapy.
      // Sub-type detail still surfaces via the "subBreakdown" field on
      // the parent — useful if the UI wants to drill down later.
      const patientIds = Array.from(new Set(allPayments.map((p) => p.patientId).filter(Boolean)));
      const patientList = patientIds.length > 0
        ? await storage.getPatientsByIds(patientIds as number[])
        : [];
      const patientById = new Map(patientList.map((p) => [p.id, p]));

      // Maps any treatment string to one of the three clinical categories.
      // Returns null if it can't classify — caller falls back to patient-flag
      // inference. Tolerant of Iraqi-Arabic spelling variants.
      const canonicalise = (raw: string | null | undefined): "طرف صناعي" | "علاج طبيعي" | "مساند طبية" | null => {
        if (!raw) return null;
        const s = raw.trim().toLowerCase()
          .replace(/[آأإ]/g, "ا")
          .replace(/ة/g, "ه")
          .replace(/ى/g, "ي");
        if (/طرف|اطراف|بتر|prosth/.test(s)) return "طرف صناعي";
        if (/مسند|مساند|حزام|دعامه|brace|support/.test(s)) return "مساند طبية";
        // Everything below is a physiotherapy sub-type — they all roll up
        // into "علاج طبيعي" at the top level.
        if (/علاج طبيعي|فيزيائي|physio|تاهيل|تمرين|تمارين|روبوت|robot|اجهز|جهاز|ابره|ابر صيني|injection/.test(s)) {
          return "علاج طبيعي";
        }
        return null;
      };

      const resolveCategory = (payment: typeof allPayments[number]): {
        category: "طرف صناعي" | "علاج طبيعي" | "مساند طبية" | "غير محدد";
        subType: string | null;
      } => {
        // Try the payment's own string first; then fall back to the
        // patient's clinical flags.
        const explicit = payment.paymentTreatmentType;
        const fromExplicit = canonicalise(explicit);
        if (fromExplicit) {
          return { category: fromExplicit, subType: explicit?.trim() ?? null };
        }
        const patient = payment.patientId ? patientById.get(payment.patientId) : undefined;
        if (patient?.isAmputee) return { category: "طرف صناعي", subType: null };
        if (patient?.isPhysiotherapy) return { category: "علاج طبيعي", subType: null };
        if (patient?.isMedicalSupport) return { category: "مساند طبية", subType: null };
        return { category: "غير محدد", subType: null };
      };

      type Bucket = {
        totalAmount: number;
        count: number;
        subBreakdown: Record<string, { totalAmount: number; count: number }>;
      };
      const treatmentMap: Record<string, Bucket> = {};

      for (const payment of allPayments) {
        const { category, subType } = resolveCategory(payment);
        if (!treatmentMap[category]) {
          treatmentMap[category] = { totalAmount: 0, count: 0, subBreakdown: {} };
        }
        treatmentMap[category].totalAmount += payment.amount;
        treatmentMap[category].count += 1;
        if (subType) {
          if (!treatmentMap[category].subBreakdown[subType]) {
            treatmentMap[category].subBreakdown[subType] = { totalAmount: 0, count: 0 };
          }
          treatmentMap[category].subBreakdown[subType].totalAmount += payment.amount;
          treatmentMap[category].subBreakdown[subType].count += 1;
        }
      }

      const result = Object.entries(treatmentMap).map(([treatmentType, data]) => ({
        treatmentType,
        totalAmount: data.totalAmount,
        count: data.count,
        subBreakdown: Object.entries(data.subBreakdown).map(([name, d]) => ({
          name,
          totalAmount: d.totalAmount,
          count: d.count,
        })),
      }));

      res.json(result);
    } catch (error) {
      console.error("Error fetching revenue by treatment:", error);
      res.status(500).json({ error: "خطأ في جلب البيانات" });
    }
  });

  // Monthly new patients report (per branch)
  app.get("/api/statistics/monthly-new-patients", isAuthenticated, async (req: any, res) => {
    try {
      //  ══ `canViewReports` — كانت محجوبةً في الواجهة فقط (إصلاحٌ
      //  2026-09-02) ═══════════════════════════════════════════════════
      //  عنصرُ «الإحصائيات» في الشريط الجانبيّ يُخفى بهذا العَلَم نفسِه
      //  (`Sidebar.tsx`)، والنقطةُ (حصريّةٌ لصفحة الإحصائيات) لم تكن تتحقّق
      //  منه إطلاقاً.
      const branchSessionForStats = (req.session as any)?.branchSession;
      if (!branchSessionForStats?.isAdmin && !Boolean(branchSessionForStats?.permissions?.canViewReports)) {
        return res.status(403).json({ message: "ليس لديك صلاحية عرض الإحصائيات" });
      }
      const filterBranchId = enforceBranchAccess(req) ?? null;

      const result = filterBranchId
        ? await db.execute(sql`
            SELECT 
              TO_CHAR(p.created_at, 'YYYY-MM') as month,
              COUNT(p.id) as total_new,
              COUNT(CASE WHEN COALESCE(p.total_cost, 0) > 0 THEN 1 END) as paid_count
            FROM patients p
            WHERE p.branch_id = ${filterBranchId}
              AND p.patient_classification = 'new'
              AND p.deleted_at IS NULL
            GROUP BY TO_CHAR(p.created_at, 'YYYY-MM')
            ORDER BY month ASC
          `)
        : await db.execute(sql`
            SELECT 
              TO_CHAR(p.created_at, 'YYYY-MM') as month,
              COUNT(p.id) as total_new,
              COUNT(CASE WHEN COALESCE(p.total_cost, 0) > 0 THEN 1 END) as paid_count
            FROM patients p
            WHERE p.patient_classification = 'new'
              AND p.deleted_at IS NULL
            GROUP BY TO_CHAR(p.created_at, 'YYYY-MM')
            ORDER BY month ASC
          `);

      const data = result.rows.map((row: any) => ({
        month: row.month,
        totalNew: Number(row.total_new),
        paidCount: Number(row.paid_count),
        unpaidCount: Number(row.total_new) - Number(row.paid_count),
      }));

      res.json(data);
    } catch (error) {
      console.error("Error fetching monthly new patients:", error);
      res.status(500).json({ error: "خطأ في جلب البيانات" });
    }
  });

  // Daily cash summary — accountant's PDF source.
  // Returns today's revenue/expenses, yesterday's running cash, and today's closing.
  // Live revenue board — the owner's own screen (owner, 2026-08-06).
  //
  // Counts ONLY money the patient actually handed over: rows in `payments`.
  // Not costs, not invoices issued, not what is owed — cash in hand today.
  //
  // The day is bounded EXACTLY as getDailyCashSummary bounds it (Baghdad
  // midnight to midnight, +03:00). Refunds are NOT deducted here (owner,
  // 2026-12-22): `today`/`total` are what came in, `refunded`/`refundedTotal`
  // what went back to patients — the net stays in the cash book and reports.
  //
  // Admin only, enforced here and not merely hidden in the UI.
  app.get("/api/dashboard/live-revenue", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    if (!branchSession?.isAdmin) {
      return res.status(403).json({ message: "غير مصرح" });
    }

    //  المصدرُ الواحد مع إشعار شاشة القفل (§4.hu — `server/live_income/snapshot.ts`): يومُ بغداد، والمحذوفُ خارجاً، وكلُّ فرعٍ بسطرٍ
    //  ولو صفراً بترتيب العرض الواحد، والمجموعُ جمعُ السطور نفسِها — فلا يختلف رقمٌ على الهاتف عن رقمٍ في اللوحة.
    res.json(await computeLiveIncome());
  });

  app.get("/api/accounting/daily-summary", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting;

    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك بالوصول للملخص اليومي" });
    }

    const dateParam = (req.query.date as string) || new Date().toISOString().split("T")[0];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
      return res.status(400).json({ error: "صيغة التاريخ غير صحيحة، يجب أن تكون YYYY-MM-DD" });
    }

    // Non-admins are forced to their own branch regardless of what the
    // client sends — defensive in case the UI sends a different branchId.
    let branchId: number | undefined;
    if (isAdmin) {
      branchId = req.query.branchId ? parseInt(req.query.branchId as string) : undefined;
    } else {
      branchId = branchSession?.branchId ?? undefined;
    }

    const summary = await storage.getDailyCashSummary(dateParam, branchId);

    // Attach branch name for the PDF header
    let branchName: string | null = null;
    if (branchId) {
      const branch = await storage.getBranch(branchId);
      branchName = branch?.name ?? null;
    }

    res.json({ ...summary, branchName });
  });

  // Accounting Summary - admin OR users with canManageAccounting permission
  app.get("/api/accounting/summary", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting;

    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك بالوصول للتقارير المحاسبية" });
    }

    const { startDate, endDate } = req.query;
    const branchId = enforceBranchAccess(req);
    const summary = await storage.getAccountingSummary(
      branchId,
      startDate as string,
      endDate as string
    );
    //  نسبةُ الدكتور — مسحوباتُ المالك (§4.ca تكملةٌ رابعة): سطرٌ مستقلّ بنسبته، لا ضمن المصاريف، والصافي قبلها وبعدها.
    const drawings = await ownerDrawingsForPeriod(branchId, summary.effectiveStartDate ?? "2000-01-01", summary.effectiveEndDate);
    res.json({ ...summary, ownerDrawings: { ...drawings, netAfter: summary.netProfit - drawings.total } });
  });

  // Get all payments for accounting
  app.get("/api/accounting/payments", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting;

    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك بالوصول للتقارير المحاسبية" });
    }

    const { startDate, endDate } = req.query;
    const branchId = enforceBranchAccess(req);
    const payments = await storage.getAllPayments(
      branchId,
      startDate as string,
      endDate as string
    );
    res.json(payments);
  });

  // Get all visits for accounting
  app.get("/api/accounting/visits", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting;

    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك بالوصول للتقارير المحاسبية" });
    }

    const { startDate, endDate } = req.query;
    const branchId = enforceBranchAccess(req);
    const visits = await storage.getAllVisits(
      branchId,
      startDate as string,
      endDate as string
    );
    res.json(visits);
  });

  // Debtors report - patients with outstanding balances
  app.get("/api/accounting/debtors", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting;

    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك بالوصول لتقرير المديونيات" });
    }

    const { minAmount } = req.query;
    const branchId = enforceBranchAccess(req);

    //  ══ البند ١٢ (§4.bc) ══ المريضُ في قائمة الفرع الذي عليه الدين فعلاً: كلفتُه المقيَّدة في الفرع ناقصَ ما دفعه
    //  فيه — من `getPatientBranchBalances` نفسِها التي تحسب «الديون» في الملخّص. وكلُّ الفروع: الملفُّ كلُّه.
    const balances = await storage.getPatientBranchBalances(branchId);
    const min = minAmount ? parseInt(minAmount as string) : 0;
    const owing = balances
      .map((b) => ({ ...b, remaining: owedOf(b) }))
      .filter((b) => b.remaining > 0 && (!min || b.remaining >= min));
    const patientRows = owing.length
      ? await db.select().from(patients).where(inArray(patients.id, owing.map((b) => b.patientId)))
      : [];
    const byId = new Map(patientRows.map((p) => [p.id, p]));
    const debtors = owing
      .filter((b) => byId.has(b.patientId))
      .map((b) => ({
        patient: byId.get(b.patientId)!,
        totalCost: b.cost,
        totalPaid: b.paid,
        remaining: b.remaining,
        /** جلساتُ علاجٍ طبيعي لم تُحضر — خارج الدين (§4.kg). */
        unattended: b.unattended,
        lastPaymentDate: b.lastPaymentDate,
      }));

    // Sort by remaining amount (descending)
    debtors.sort((a, b) => b.remaining - a.remaining);
    
    res.json(debtors);
  });

  // Monthly financial trends
  app.get("/api/accounting/monthly-trends", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting;

    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك بالوصول للتقارير المحاسبية" });
    }

    const { months = 12 } = req.query;
    const numMonths = parseInt(months as string);
    const branchId = enforceBranchAccess(req);

    const trends = [];
    const now = new Date();

    for (let i = numMonths - 1; i >= 0; i--) {
      const startDate = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const endDate = new Date(now.getFullYear(), now.getMonth() - i + 1, 0);

      const startStr = startDate.toISOString().split('T')[0];
      const endStr = endDate.toISOString().split('T')[0];

      const summary = await storage.getAccountingSummary(
        branchId,
        startStr,
        endStr
      );
      
      trends.push({
        month: startDate.toLocaleDateString('ar-IQ-u-nu-latn', { year: 'numeric', month: 'long' }),
        monthDate: startStr,
        ...summary
      });
    }
    
    res.json(trends);
  });

  // Profitability by service type
  app.get("/api/accounting/profitability-by-service", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting;

    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك بالوصول للتقارير المحاسبية" });
    }

    const branchId = enforceBranchAccess(req);

    //  ══ البند ١٥ (§4.be) — مالُ القسم وحده ══ كان كلُّ قسمٍ يأخذ مرضاه بعلَم الملفّ (`is_amputee`…) ثمّ **كلفةَ الملفّ
    //  كلَّها وكلَّ دفعاته** — فمريضُ الطرف والعلاج الطبيعي يُعدّ في الاثنين كاملاً، ومجموعُ البطاقات ضعفُ الحقيقة.
    //  والآن من `getAccountingSummary` نفسِها (منذ البداية، بلا فترة): المبيعاتُ قيودُ الدفتر بقسم حالتها، والمقبوضُ الدفعاتُ
    //  الموسومةُ بحالةٍ من القسم، وبقاعدة البند ١٢ للفرع (ما قُيِّد ودُفع فيه). وما لم يُصنَّف صفٌّ ظاهر — فيتساوى المجموعُ والإجماليّ.
    const acct = await storage.getAccountingSummary(branchId);
    const dep = acct.byDepartment;
    const counts = await db.execute(sql`
      SELECT pc.case_type AS dept, COUNT(DISTINCT pc.patient_id)::int AS n
        FROM patient_cases pc
        JOIN patients p ON p.id = pc.patient_id AND p.deleted_at IS NULL
       WHERE EXISTS (SELECT 1 FROM cost_entries e WHERE e.case_id = pc.id
                       AND (${branchId ?? null}::int IS NULL OR e.branch_id = ${branchId ?? null}::int))
          OR EXISTS (SELECT 1 FROM payments y WHERE y.case_id = pc.id
                       AND (${branchId ?? null}::int IS NULL OR y.branch_id = ${branchId ?? null}::int))
       GROUP BY 1`);
    const countOf = (k: string) => Number(((counts as any).rows ?? []).find((r: any) => r.dept === k)?.n ?? 0);
    const row = (key: string, name: string, revenue: number, paid: number, patientCount: number) => ({
      serviceType: key, serviceName: name, patientCount,
      totalRevenue: revenue, totalPaid: paid, remaining: revenue - paid,
      collectionRate: revenue > 0 ? Math.round((paid / revenue) * 100) : 0,
    });
    const profitability = [
      row("prosthetic", "الأطراف الصناعية", dep.prosthetic.revenue, dep.prosthetic.paid, countOf("prosthetic")),
      row("medical_support", "المساند الطبية", dep.medical_support.revenue, dep.medical_support.paid, countOf("medical_support")),
      row("physiotherapy", "العلاج الطبيعي", dep.physiotherapy.revenue, dep.physiotherapy.paid, countOf("physiotherapy")),
    ];
    //  مالٌ قديم لم يُثبَت قسمُه (أجهزةٌ قديمة غيرُ مفصولة + غيرُ المصنَّف) — يُعرَض ولا يُوزَّع بالتخمين.
    const otherRevenue = (dep.legacyDevicesUnsplit?.revenue || 0) + (dep.unclassified.revenue || 0);
    const otherPaid = dep.unclassified.paid || 0;
    if (otherRevenue !== 0 || otherPaid !== 0) {
      profitability.push(row("unclassified", "مالٌ قديم غير مصنَّف", otherRevenue, otherPaid, 0));
    }
    
    res.json(profitability);
  });

  // Branch comparison
  app.get("/api/accounting/branch-comparison", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting;

    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك بالوصول للتقارير المحاسبية" });
    }

    const { startDate, endDate } = req.query;
    // Non-admins only see their own branch in the comparison; admins see all.
    const allowedBranchId = enforceBranchAccess(req);
    const allBranches = await storage.getBranches();
    const branches = allowedBranchId !== undefined
      ? allBranches.filter((b) => b.id === allowedBranchId)
      : allBranches;

    const comparison = [];

    for (const branch of branches) {
      const summary = await storage.getAccountingSummary(
        branch.id,
        startDate as string,
        endDate as string
      );

      const patients = await storage.getPatients(branch.id);

      comparison.push({
        branchId: branch.id,
        branchName: branch.name,
        patientCount: patients.length,
        ...summary
      });
    }
    
    // Sort by net profit (descending)
    comparison.sort((a, b) => b.netProfit - a.netProfit);
    
    res.json(comparison);
  });

  // ======================= CRON / EXTERNAL BRIEFING =======================
  // Read-only endpoint for scheduled external consumers (e.g. nightly
  // briefing). Protected by a bearer-style query key stored in the
  // CRON_API_KEY environment variable — no session/cookie required.
  app.get("/api/cron/daily-income", async (req, res) => {
    const cronKey = process.env.CRON_API_KEY;
    if (!cronKey || req.query.key !== cronKey) {
      return res.status(403).json({ error: "Forbidden" });
    }

    // Which date to report on — defaults to today Baghdad time.
    const targetDate = typeof req.query.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
      ? req.query.date
      : undefined; // undefined = today

    const allBranches = await storage.getBranches();

    const rows: Array<{
      branchId: number;
      branchName: string;
      paymentCount: number;
      totalIncome: number;
      newPatients: number;
      totalExpenses: number;
    }> = [];

    let grandIncome = 0;
    let grandExpenses = 0;
    let grandPatients = 0;

    for (const branch of allBranches) {
      // Payments (income)
      const paymentsResult = await db.execute(sql`
        SELECT COUNT(*)::int AS cnt, COALESCE(SUM(amount), 0)::int AS total
        FROM payments pay
        WHERE pay.branch_id = ${branch.id}
          AND ${rangeBetweenSql("pay.date", sql`COALESCE(${targetDate ?? null}::date, (NOW() AT TIME ZONE 'Asia/Baghdad')::date)`, sql`COALESCE(${targetDate ?? null}::date, (NOW() AT TIME ZONE 'Asia/Baghdad')::date)`, false)}
          AND ${belongsToActivePatientSql("pay")}
      `);
      const pRow = paymentsResult.rows[0] as any;

      // New patients
      const patientsResult = await db.execute(sql`
        SELECT COUNT(*)::int AS cnt
        FROM patients
        WHERE branch_id = ${branch.id}
          AND ${rangeBetweenSql("created_at", sql`COALESCE(${targetDate ?? null}::date, (NOW() AT TIME ZONE 'Asia/Baghdad')::date)`, sql`COALESCE(${targetDate ?? null}::date, (NOW() AT TIME ZONE 'Asia/Baghdad')::date)`, false)}
          AND deleted_at IS NULL
      `);
      const ptRow = patientsResult.rows[0] as any;

      // Expenses
      const expensesResult = await db.execute(sql`
        SELECT COUNT(*)::int AS cnt, COALESCE(SUM(amount), 0)::int AS total
        FROM expenses
        WHERE branch_id = ${branch.id}
          AND expense_date = COALESCE(${targetDate ?? null}::date, (NOW() AT TIME ZONE 'Asia/Baghdad')::date)
      `);
      const eRow = expensesResult.rows[0] as any;

      const income = Number(pRow?.total ?? 0);
      const expenses = Number(eRow?.total ?? 0);
      const newPat = Number(ptRow?.cnt ?? 0);

      grandIncome += income;
      grandExpenses += expenses;
      grandPatients += newPat;

      rows.push({
        branchId: branch.id,
        branchName: branch.name,
        paymentCount: Number(pRow?.cnt ?? 0),
        totalIncome: income,
        newPatients: newPat,
        totalExpenses: expenses,
      });
    }

    // Optionally also email the briefing (used by the nightly scheduler
    // and for on-demand tests): ?send=email
    let emailResult: { success: boolean; error?: string } | undefined;
    if (req.query.send === "email") {
      const { sendDailyIncomeEmail } = await import("./daily_income");
      emailResult = await sendDailyIncomeEmail(targetDate);
    }

    res.json({
      date: targetDate || new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Baghdad" }),
      branches: rows,
      totals: {
        totalIncome: grandIncome,
        totalExpenses: grandExpenses,
        netIncome: grandIncome - grandExpenses,
        newPatients: grandPatients,
      },
      ...(emailResult ? { emailSent: emailResult.success, emailError: emailResult.error } : {}),
    });
  });

  app.get("/api/reports/nightly", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting;
    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك بالوصول لهذا التقرير" });
    }
    const { getNightlyReportData } = await import("./backup");
    const data = await getNightlyReportData();
    res.json(data);
  });

  // ======================= INVOICE ENDPOINTS =======================

  const mayReadInvoices = (req: any): boolean => {
    const bs = req.session?.branchSession;
    return Boolean(bs?.isAdmin) || bs?.permissions?.canManageAccounting === true;
  };

  // Get all invoices (admin-only or branch-filtered)
  const mayViewPatientsOf = (req: any) => {
    const bs = (req.session as any)?.branchSession;
    return Boolean(bs?.isAdmin) || bs?.permissions?.canViewPatients === true;
  };
  /** اسمُ مرضى الفواتير وهاتفُهم وعنوانُهم وعمرُهم — استعلامٌ واحد لمفاتيح الصفحة (§4.ig). */
  async function invoicePatientNames(ids: Array<number | null | undefined>) {
    const uniq = Array.from(new Set(ids.filter((x): x is number => Number.isFinite(x as number))));
    const out = new Map<number, { name: string; phone: string | null; address: string | null; age: string | null; patientCode: string | null }>();
    if (!uniq.length) return out;
    const r = await db.execute(sql`SELECT id, name, phone, address, age, patient_code FROM patients WHERE id IN (${sql.join(uniq.map((x) => sql`${x}`), sql`, `)})`);
    for (const row of r.rows as any[]) out.set(Number(row.id), { name: row.name, phone: row.phone, address: row.address, age: row.age == null ? null : String(row.age), patientCode: row.patient_code ?? null });
    return out;
  }

  app.get("/api/invoices", isAuthenticated, async (req: any, res) => {
    //  **المفتاحُ يحكم** (قرارُ المالك ٢٠٢٦-٠٩-٣٠، تدقيقُ لوحة الصلاحيات): الفواتيرُ وثائقُ المحاسبة،
    //  وكانت تُقرأ لكلّ مسجَّل. تُقرأ الآن بمفتاح «إدارة المحاسبة» — نفسِ ما يُظهر تبويبَها.
    if (!mayReadInvoices(req)) {
      return res.status(403).json({ error: "ليس لديك صلاحية المحاسبة" });
    }
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    
    const { status, patientId, startDate, endDate } = req.query;
    const filterBranchId = enforceBranchAccess(req);

    const invoices = await storage.getInvoices(filterBranchId, status as string, patientId ? parseInt(patientId) : undefined, startDate as string, endDate as string);
    //  اسمُ المريض مع الفاتورة (§4.ig) — كانت الصفحةُ تجلب كلَّ المرضى بزياراتهم ودفعاتهم لتقرأ الاسم وحده.
    //  وبصلاحية «عرض المرضى» وحدها — مَن يملك المحاسبةَ بلا عرض المرضى يرى «#رقم» كما كان (من المراجعة المستقلّة).
    const names = mayViewPatientsOf(req) ? await invoicePatientNames(invoices.map((i: any) => i.patientId)) : new Map();
    res.json(invoices.map((i: any) => ({ ...i, patientName: names.get(i.patientId)?.name ?? null })));
  });

  // Bulk-fetch items for multiple invoices in one query — used by the
  // invoice list to render a "service summary" cell without an N+1
  // storm. Branch isolation is enforced via the invoice list call,
  // not here, so we accept arbitrary IDs (the list query already
  // filtered them by branch). Returns a flat array — caller groups by
  // invoiceId.
  app.get("/api/invoice-items/bulk", isAuthenticated, async (req: any, res) => {
    if (!mayReadInvoices(req)) {
      return res.status(403).json({ error: "ليس لديك صلاحية المحاسبة" });
    }
    const raw = String(req.query.invoiceIds ?? "");
    if (!raw) return res.json([]);
    const ids = raw
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);
    if (ids.length === 0) return res.json([]);
    if (ids.length > 500) {
      return res.status(400).json({ error: "تم طلب عدد كبير جداً من الفواتير" });
    }
    //  وفواتيرُ فرعٍ آخر تُسقَط كقراءة الفاتورة الواحدة (§4.bo) — كانت تُقرأ بنودُها بأرقامها.
    const allowedBulk = accessibleBranchesFor(req);
    let visibleIds = ids;
    if (allowedBulk !== null) {
      if (allowedBulk.length === 0) return res.json([]);
      const r = await db.execute(sql`
        SELECT id FROM invoices
         WHERE id IN (${sql.join(ids.map((x) => sql`${x}`), sql`, `)})
           AND branch_id IN (${sql.join(allowedBulk.map((b) => sql`${b}`), sql`, `)})
      `);
      visibleIds = (r.rows ?? []).map((x: any) => Number(x.id));
      if (visibleIds.length === 0) return res.json([]);
    }
    const items = await storage.getInvoiceItemsForInvoices(visibleIds);
    res.json(items);
  });

  // Get single invoice with items
  app.get("/api/invoices/:id", isAuthenticated, async (req: any, res) => {
    if (!mayReadInvoices(req)) {
      return res.status(403).json({ error: "ليس لديك صلاحية المحاسبة" });
    }
    const id = parseInt(req.params.id);
    const invoice = await storage.getInvoiceById(id);
    if (!invoice) {
      return res.status(404).json({ error: "الفاتورة غير موجودة" });
    }
    //  وفاتورةُ فرعٍ آخر لا تُقرأ برقمها — كانت بلا فحصِ فرعٍ إطلاقاً.
    const allowedInv = accessibleBranchesFor(req);
    if (allowedInv !== null && !allowedInv.includes(invoice.branchId)) {
      return res.status(403).json({ error: "غير مصرح لك بهذا الفرع" });
    }
    //  والمدفوعُ كما في ملفّ المريض لحظةَ الفتح — لا كما كان قبل ثانيتين (§4.ke التكملة).
    await followPatientFileSafely(invoice.patientId);
    Object.assign(invoice, await storage.getInvoiceById(id));
    const items = await storage.getInvoiceItems(id);
    //  وبياناتُ المريض لورقة الفاتورة المطبوعة (§4.ig).
    const patient = mayViewPatientsOf(req) ? (await invoicePatientNames([invoice.patientId])).get(invoice.patientId) ?? null : null;
    //  وترويسةُ الفرع وأجهزةُ المريض المُباعة كما سُجّلت، لورقة الفاتورة (§4.ke) — بصلاحية «عرض المرضى»، وبلا سعرِ جهازٍ في الجواب.
    const [branch] = await db.select({ name: branches.name }).from(branches).where(eq(branches.id, invoice.branchId));
    const sheets = patient ? (await intakeSheetsFor(invoice.patientId, { withMoney: true }))?.sheets ?? [] : [];
    const { devices, suggested } = invoiceDevicesFor(items, sheets);
    res.json({ ...invoice, items, patientName: patient?.name ?? null, patient, branchName: branch?.name ?? null, devices, suggestedDeviceIds: suggested });
  });

  // Generate next invoice number
  app.get("/api/invoices/next-number", isAuthenticated, async (req: any, res) => {
    const nextNumber = await storage.getNextInvoiceNumber();
    res.json({ invoiceNumber: nextNumber });
  });

  // Create invoice — admin or accountant (canManageAccounting)
  app.post("/api/invoices", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canCreate = isAdmin || branchSession?.permissions?.canManageAccounting;
    const user = req.user;
    const userId = branchSession?.userId ?? null;

    if (!canCreate) {
      return res.status(403).json({ error: "غير مصرح لك بإنشاء الفواتير" });
    }

    try {
      // applyPriorCredit is a client-only flag controlling whether we
      // auto-apply unallocated patient session payments to this new
      // invoice. Defaults to true to preserve the previous behaviour
      // for any existing client; new code passes false explicitly when
      // the invoice is for a specific service rather than the full
      // patient account.
      //
      // paidNow is an auxiliary cash-at-creation hint (invoice cash truth,
      // 2026-08-26): an up-front amount the patient pays the moment the
      // invoice is issued. It used to be replayed as a SEPARATE call to the
      // old, now-deprecated /payment endpoint AFTER the invoice already
      // existed — a window where the invoice could be created (and prior
      // credit applied) while the up-front cash failed to attach, reported
      // to the user as a generic creation error. It is now processed in the
      // SAME server operation as creation, items, and prior-credit
      // allocation (createInvoiceWithCash): either all of it commits, or
      // none of it does.
      const { items, applyPriorCredit, paidNow, ...invoiceData } = req.body;
      const shouldApplyCredit = applyPriorCredit !== false;

      // Non-admins can only file invoices for their own branch — pin
      // server-side regardless of what the client sends.
      if (!isAdmin && branchSession?.branchId) {
        invoiceData.branchId = branchSession.branchId;
      }

      // Generate invoice number if not provided
      if (!invoiceData.invoiceNumber) {
        invoiceData.invoiceNumber = await storage.getNextInvoiceNumber();
      }

      invoiceData.createdBy = branchSession?.userId
        ? String(branchSession.userId)
        : user?.claims?.sub || "unknown";

      const actor = {
        userId, userName: branchSession?.displayName ?? null,
        ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
      };

      // Prior credit: the session payments behind it already posted
      // Dr Cash / Cr Revenue when collected, and issuing this invoice posts
      // Dr AR / Cr Revenue for the full total — so the credited part was
      // revenue twice. `createJournalForInvoicePriorCredit` below settles it
      // (Dr Revenue / Cr AR for the credit) — §4.ar item 6. paidNow is fresh
      // cash and posts its own Dr Cash / Cr AR entry, same as /collect.
      const result = await createInvoiceWithCash({
        invoiceData,
        items: Array.isArray(items) ? items : [],
        applyPriorCredit: shouldApplyCredit,
        paidNow: Number(paidNow) > 0 ? Number(paidNow) : 0,
        actor,
      });

      // Auto-journal (safe to fail, logged) — issuance first, then the
      // up-front collection's own entry, exactly like /collect's ordering.
      await createJournalForInvoice(result.invoice, result.items, userId);
      if (result.creditApplied > 0) {
        await createJournalForInvoicePriorCredit(result.invoice, result.items, result.creditApplied, userId);
      }
      if (result.payment) {
        await createJournalForInvoicePayment(result.invoice, result.payment.amount, userId);
      }

      res.json({ ...result.invoice, creditApplied: result.creditApplied });
    } catch (err: any) {
      if (err instanceof InvoiceCashError) {
        return res.status(err.status).json({ error: err.message });
      }
      res.status(400).json({ error: err.message });
    }
  });

  // Update invoice — admin or any user with canManageAccounting (e.g.
  // branch_manager). Branch isolation enforced for non-admins.
  app.patch("/api/invoices/:id", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canManage = isAdmin || branchSession?.permissions?.canManageAccounting;
    const userId = branchSession?.userId ?? null;

    if (!canManage) {
      return res.status(403).json({ error: "غير مصرح لك بتعديل الفواتير" });
    }

    const id = parseInt(req.params.id);
    try {
      // Branch isolation for branch_manager: they can only edit
      // invoices that belong to their own branch.
      if (!isAdmin && branchSession?.branchId) {
        const existing = await storage.getInvoiceById(id);
        if (!existing) {
          return res.status(404).json({ error: "الفاتورة غير موجودة" });
        }
        if (existing.branchId !== branchSession.branchId) {
          return res.status(403).json({ error: "لا يمكنك تعديل فاتورة من فرع آخر" });
        }
      }

      const { items, ...invoiceData } = req.body;

      // Money moves through ONE door (accounting audit, 2026-07-29): cash
      // against an invoice is recorded via /collect below, which writes a
      // real payment row (so الوارد sees it) and updates the invoice
      // atomically. A raw paidAmount edit here would move money invisibly.
      //  وما يتبع ملفَّ المريض لا يكتبه إلا `invoice_follow.ts` (§4.ke).
      for (const k of ["paidAmount", "filePaid", "followAfterPaymentId", "followAll"]) delete (invoiceData as any)[k];

      const invoice = await storage.updateInvoice(id, invoiceData);

      // Update items if provided
      const newItems = [];
      if (items && Array.isArray(items)) {
        // Delete existing items and recreate
        await storage.deleteInvoiceItems(id);
        for (const item of items) {
          const created = await storage.createInvoiceItem({
            ...item,
            invoiceId: id,
          });
          newItems.push(created);
        }
      }

      // Auto-journal: reverse old issuance entry, create new (safe to fail)
      await reverseJournalForSource("invoice", id, userId, "تعديل الفاتورة");
      if (invoice) {
        const itemsForJournal = items && Array.isArray(items) ? newItems : await storage.getInvoiceItems(id);
        await createJournalForInvoice(invoice, itemsForJournal, userId);
        await followPatientFileSafely(invoice.patientId);
      }

      if (invoice) {
        await logAudit({
          entityType: "invoice",
          entityId: id,
          action: "update",
          userId,
          userName: branchSession?.displayName ?? null,
          branchId: invoice.branchId,
          newValues: { total: invoice.total },
        });
      }

      res.json(invoice);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Delete invoice — admin or any user with canManageAccounting.
  // ---- «تسجيل قبض» على فاتورة -----------------------------------------------
  // The ONE door for invoice cash (accounting audit, 2026-07-29). The owner
  // confirmed real money is collected against invoices; before this, there was
  // no way to record it — the invoice stayed «قيد الانتظار» after the patient
  // paid, and any ad-hoc paidAmount edit would have been invisible to الوارد.
  // This writes a REAL payment row (entering الوارد like all cash, linked via
  // invoice_id) and updates the invoice's paidAmount/status with it.
  app.post("/api/invoices/:id/collect", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    if (!canCollectInvoice(branchSession)) return res.status(403).json({ error: "غير مصرح لك بتسجيل القبض" });

    try {
      const id = parseInt(req.params.id);
      const result = await collectInvoicePayment({
        invoiceId: id,
        amount: Number(req.body?.amount) || 0,
        allowedBranches: accessibleBranchesFor(req),
        actor: {
          userId: branchSession?.userId ?? null, userName: branchSession?.displayName ?? null,
          ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        },
      });

      // Auto-journal: Dr Cash / Cr AR (safe to fail, logged) — after COMMIT,
      // same safe-to-fail convention as every other auto-journal call.
      await createJournalForInvoicePayment(result.invoice, result.newPaid - result.previousPaid, branchSession?.userId ?? null);

      res.json({ invoice: result.invoice, payment: result.payment });
    } catch (err: any) {
      if (err instanceof InvoiceCashError) return res.status(err.status).json({ error: err.message });
      console.error("Error collecting invoice payment:", err);
      res.status(500).json({ error: "تعذّر تسجيل القبض" });
    }
  });

  app.delete("/api/invoices/:id", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canManage = isAdmin || branchSession?.permissions?.canManageAccounting;
    const userId = branchSession?.userId ?? null;

    if (!canManage) {
      return res.status(403).json({ error: "غير مصرح لك بحذف الفواتير" });
    }

    const id = parseInt(req.params.id);
    try {
      // ══ الحذفُ الصريحُ ليس آليّةَ عكسٍ ماليّ، والفحصُ يقع تحت القفل نفسِه
      // الذي يستعمله القبضُ (٢٠٢٦-٠٨-٢٦) ══════════════════════════════════
      // كان الفحصُ («أعليها تسوية؟») يُقرأ هنا بلا قفل، ثمّ يُفتَح حذفٌ لاحقاً
      // منفصل — نافذةٌ حقيقية: قبضٌ متزامنٌ (`collectInvoicePayment`، الذي
      // يقفل الصفَّ `FOR UPDATE`) قد ينجز دفعتَه بين القراءة وبين الحذف، فتُحذَف
      // فاتورةٌ وصفُّ دفعتها الجديد يبقى يتيماً (`payments.invoice_id` بلا
      // مفتاحٍ أجنبيّ عمداً — درسُ ٠٣٨). `deleteInvoiceIfUntouched` تنادي
      // **نفسَ** قفل `collectInvoicePayment`، فالفحصُ والحذفُ قرارٌ ذرّيٌّ
      // واحد لا يتنازعه قبضٌ متزامن. التفصيلُ في `accounting/invoice_cash.ts`.
      await deleteInvoiceIfUntouched({
        invoiceId: id,
        isAdmin: Boolean(isAdmin),
        sessionBranchId: branchSession?.branchId ?? null,
        actor: {
          userId, userName: branchSession?.displayName ?? null,
          ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        },
      });

      // القيدان خارج معاملة الحذف عمداً — عرفُ «الآمن للفشل» القائم
      // (`createJournalEntry`/`reverseJournalEntry` يفتحان مسبحَ اتّصالٍ
      // خاصّاً بهما، فلا ينضمّان إلى معاملة الحذف). والذرّيةُ التي تهمّ
      // محفوظةٌ فعلاً: القفلُ أعلاه أثبت — قبل أن يُكتب حرفٌ — أن لا مالَ على
      // الفاتورة، فحذفُها ليس عمليةَ عكسٍ ماليّ يحتاج تزامناً مع هذا القيد.
      await reverseJournalForSource("invoice", id, userId, "حذف الفاتورة");
      await reverseJournalForSource("invoice_payment", id, userId, "حذف الفاتورة");
      //  وقيدُ الرصيد السابق المطبَّق (§4.ke التكملة ٣) — وإلّا بقي يُنقص الإيرادَ والذممَ بلا فاتورة.
      await reverseJournalForSource("invoice_credit", id, userId, "حذف الفاتورة");

      res.json({ success: true });
    } catch (err: any) {
      if (err instanceof InvoiceCashError) return res.status(err.status).json({ error: err.message });
      res.status(400).json({ error: err.message });
    }
  });

  // ---- «تسجيل دفعة» على فاتورة — DEPRECATED COMPATIBILITY ALIAS -------------
  // Invoice cash truth (2026-08-26): this endpoint used to be a SECOND,
  // independent money implementation — it wrote the correct journal
  // (Dr Cash / Cr AR) but created NO real `payments` row (so the cash was
  // invisible to الوارد/branch cash readers), skipped branch-scope checks
  // entirely, and validated overpayment more weakly than /collect.
  //
  // It is kept ONLY for any stale client still calling it — the CURRENT
  // Accounting.tsx never does (invoice creation sends paidNow to POST
  // /api/invoices directly; see createInvoiceWithCash). It now delegates to
  // the EXACT SAME canonical writer as /collect — same permissions, same
  // server-side branch scope, same row lock, same overpayment rule, same
  // real payment row, same journal, same audit. There is no independent
  // money logic left here to drift. May be removed once nothing calls it.
  app.post("/api/invoices/:id/payment", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    if (!canCollectInvoice(branchSession)) {
      return res.status(403).json({ error: "غير مصرح لك بتسجيل المدفوعات" });
    }

    try {
      const id = parseInt(req.params.id);
      const result = await collectInvoicePayment({
        invoiceId: id,
        amount: Number(req.body?.amount) || 0,
        allowedBranches: accessibleBranchesFor(req),
        actor: {
          userId: branchSession?.userId ?? null, userName: branchSession?.displayName ?? null,
          ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        },
      });

      // Auto-journal: Dr Cash / Cr AR (safe to fail, logged)
      await createJournalForInvoicePayment(result.invoice, result.newPaid - result.previousPaid, branchSession?.userId ?? null);

      // Response shape preserved for whatever stale client still calls this
      // (the bare updated invoice, not the {invoice, payment} wrapper /collect
      // returns) — a compatibility alias changes behaviour, not contract.
      res.json(result.invoice);
    } catch (err: any) {
      if (err instanceof InvoiceCashError) return res.status(err.status).json({ error: err.message });
      console.error("Error recording invoice payment (deprecated /payment alias):", err);
      res.status(500).json({ error: "تعذّر تسجيل الدفعة" });
    }
  });

  // Get invoice statistics (admin-only)
  app.get("/api/invoices/stats/summary", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    
    if (!isAdmin) {
      return res.status(403).json({ error: "غير مصرح لك بالوصول للإحصائيات" });
    }
    
    const { branchId, startDate, endDate } = req.query;
    const stats = await storage.getInvoiceStats(
      branchId ? parseInt(branchId) : undefined,
      startDate as string,
      endDate as string
    );
    res.json(stats);
  });

  // ======================= VENDOR & PURCHASE ROUTES =======================

  // List vendors — anyone with accounting access (read-only for accountant role)
  app.get("/api/vendors", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting;
    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك بالوصول للموردين" });
    }
    const includeInactive = req.query.includeInactive === "true";
    const list = await storage.getVendors(!includeInactive);
    res.json(list);
  });

  app.get("/api/vendors/:id", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting;
    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك" });
    }
    const id = parseInt(req.params.id);
    const vendor = await storage.getVendorById(id);
    if (!vendor) return res.status(404).json({ error: "المورد غير موجود" });
    res.json(vendor);
  });

  // Create vendor — admin or accountant
  app.post("/api/vendors", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAdd = isAdmin || branchSession?.permissions?.canManageAccounting;
    if (!canAdd) {
      return res.status(403).json({ error: "غير مصرح لك بإضافة مورد" });
    }
    try {
      const data = insertVendorSchema.parse(req.body);
      const vendor = await storage.createVendor(data);
      res.json(vendor);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Update vendor — admin only (per the edit policy)
  app.patch("/api/vendors/:id", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    if (!branchSession?.isAdmin) {
      return res.status(403).json({ error: "فقط المسؤول يمكنه تعديل الموردين" });
    }
    const id = parseInt(req.params.id);
    try {
      const data = insertVendorSchema.partial().parse(req.body);
      const vendor = await storage.updateVendor(id, data);
      res.json(vendor);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Soft-delete vendor (deactivate) — admin only
  app.delete("/api/vendors/:id", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    if (!branchSession?.isAdmin) {
      return res.status(403).json({ error: "فقط المسؤول يمكنه حذف الموردين" });
    }
    const id = parseInt(req.params.id);
    await storage.deactivateVendor(id);
    res.json({ success: true });
  });

  // List purchases
  app.get("/api/purchases", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting;
    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك بالوصول للمشتريات" });
    }
    let { branchId, vendorId, status, startDate, endDate } = req.query as any;
    // Non-admins are forced to their own branch
    if (!isAdmin) {
      branchId = branchSession?.branchId;
    }
    const list = await storage.getPurchases(
      branchId ? parseInt(branchId) : undefined,
      vendorId ? parseInt(vendorId) : undefined,
      status,
      startDate,
      endDate
    );
    res.json(list);
  });

  app.get("/api/purchases/:id", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting;
    if (!canAccess) return res.status(403).json({ error: "غير مصرح لك" });
    const id = parseInt(req.params.id);
    const purchase = await storage.getPurchaseById(id);
    if (!purchase) return res.status(404).json({ error: "الشراء غير موجود" });
    res.json(purchase);
  });

  // Create purchase — admin or accountant. Auto-journals based on payment_method.
  app.post("/api/purchases", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAdd = isAdmin || branchSession?.permissions?.canManageAccounting;
    const userId = branchSession?.userId ?? null;
    const user = req.user;
    if (!canAdd) {
      return res.status(403).json({ error: "غير مصرح لك بإضافة شراء" });
    }
    try {
      // Non-admins cannot file a purchase against any branch other than
      // their own. Pin server-side regardless of what the client sends.
      const body = { ...req.body };
      if (!isAdmin && branchSession?.branchId) {
        body.branchId = branchSession.branchId;
      }
      const data = insertPurchaseSchema.parse(body);
      const purchase = await storage.createPurchase({
        ...data,
        createdBy: branchSession?.userId
          ? String(branchSession.userId)
          : user?.claims?.sub || "unknown",
      });
      // Auto-journal: Dr Expense / Cr AP (credit) or Cr Cash (cash)
      await createJournalForPurchase(purchase, userId);
      res.json(purchase);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Update purchase — admin only
  app.patch("/api/purchases/:id", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    if (!branchSession?.isAdmin) {
      return res.status(403).json({ error: "فقط المسؤول يمكنه تعديل المشتريات" });
    }
    const id = parseInt(req.params.id);
    const userId = branchSession?.userId ?? null;
    try {
      const existing = await storage.getPurchaseById(id);
      if (!existing) return res.status(404).json({ error: "الشراء غير موجود" });

      const data = insertPurchaseSchema.partial().parse(req.body);
      const updated = await storage.updatePurchase(id, data);
      // Reverse old journal and post a new one to keep books accurate
      await reverseJournalForSource("purchase", id, userId, "تعديل الشراء");
      if (updated) {
        await createJournalForPurchase(updated, userId);
      }
      res.json(updated);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Delete purchase — admin only
  app.delete("/api/purchases/:id", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    if (!branchSession?.isAdmin) {
      return res.status(403).json({ error: "فقط المسؤول يمكنه حذف المشتريات" });
    }
    const id = parseInt(req.params.id);
    const userId = branchSession?.userId ?? null;
    // Reverse all related journals first (purchase + any vendor payments)
    await reverseJournalForSource("purchase", id, userId, "حذف الشراء");
    await reverseJournalForSource("vendor_payment", id, userId, "حذف الشراء");
    await storage.deletePurchase(id);
    res.json({ success: true });
  });

  // Record a payment to a vendor for an existing purchase
  app.post("/api/purchases/:id/payment", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canRecord = isAdmin || branchSession?.permissions?.canManageAccounting;
    const userId = branchSession?.userId ?? null;
    if (!canRecord) {
      return res.status(403).json({ error: "غير مصرح لك بتسجيل دفعات الموردين" });
    }
    const id = parseInt(req.params.id);
    const { amount } = req.body;
    try {
      const purchase = await storage.getPurchaseById(id);
      if (!purchase) return res.status(404).json({ error: "الشراء غير موجود" });

      const paymentAmount = Number(amount) || 0;
      if (paymentAmount <= 0) {
        return res.status(400).json({ error: "مبلغ الدفعة يجب أن يكون أكبر من صفر" });
      }

      const newPaidAmount = (purchase.paidAmount || 0) + paymentAmount;
      let newStatus = "partial";
      if (newPaidAmount >= purchase.totalAmount) newStatus = "paid";
      else if (newPaidAmount === 0) newStatus = "pending";

      const updated = await storage.updatePurchase(id, {
        paidAmount: newPaidAmount,
        status: newStatus,
      } as any);
      // Auto-journal: Dr AP / Cr Cash
      await createJournalForVendorPayment(purchase, paymentAmount, userId);
      res.json(updated);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Purchase summary — admin or accountant
  app.get("/api/purchases/stats/summary", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting;
    if (!canAccess) return res.status(403).json({ error: "غير مصرح لك" });
    let { branchId, startDate, endDate } = req.query as any;
    if (!isAdmin) branchId = branchSession?.branchId;
    const summary = await storage.getPurchasesSummary(
      branchId ? parseInt(branchId) : undefined,
      startDate,
      endDate
    );
    res.json(summary);
  });

  // ======================= AI ASSIST ROUTES =======================

  // Tells the client whether AI features are available.
  // Lets the UI hide AI buttons gracefully when ANTHROPIC_API_KEY isn't set.
  app.get("/api/ai/status", isAuthenticated, (_req, res) => {
    res.json({ enabled: isAiEnabled() });
  });

  // Suggests an expense category from a free-form Arabic description.
  // Admin or accountant only — same gate as the rest of accounting.
  app.post("/api/ai/categorize-expense", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting;
    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك باستخدام الذكاء الاصطناعي" });
    }
    const { description } = req.body ?? {};
    if (typeof description !== "string" || !description.trim()) {
      return res.status(400).json({ error: "الوصف مطلوب" });
    }
    const result = await suggestExpenseCategory(description);
    if (!result.ok) {
      const status = result.reason === "disabled" ? 503 : result.reason === "rate_limit" ? 429 : 502;
      return res.status(status).json({ error: result.message, reason: result.reason });
    }
    res.json({ category: result.value });
  });

  // Conversational assistant — **one assistant, two server modes**.
  //
  // كلّ موظّف مصادَق يستعمله. لكنّ المال بابُه مغلق بنيوياً: مَن لا يملك
  // `canUseFinance` يمرّ على المسار العام، فلا لقطةَ مالية تُبنى ولا تابعَ
  // مالي في `storage` يُستدعى أصلاً — والمنع في الشيفرة لا في تعليمة
  // الـprompt، فالنموذج لا يُفشي رقماً لم يصله.
  //
  // والهوية من الجلسة وحدها: `resolveAiAccess` لا يرى الطلب، فلا حقلٌ في
  // جسمه ولا جملةٌ في رسالة المستخدم يمكن أن ترفع صلاحية.
  app.post("/api/ai/chat", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;

    const { messages, pagePath, conversationId } = req.body ?? {};
    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: "messages مطلوبة" });
    }
    // Trim history to the last 10 turns — keeps prompt size bounded and
    // matches what users actually need (recent context only).
    const history: ChatMessage[] = messages.slice(-10).map((m: any) => ({
      role: m.role === "assistant" ? "assistant" : "user",
      content: String(m.content ?? "").slice(0, 2000),
    }));

    // Branch isolation: the SAME accounting scope the rest of the system
    // uses — non-admins are pinned to their own branch, and only an admin
    // may narrow to a chosen one. A crafted branchId from a non-admin has
    // no effect because enforceBranchAccess never reads it for them.
    const scopeBranchId = enforceBranchAccess(req);
    let branchName: string | null = null;
    if (scopeBranchId) {
      const branches = await storage.getBranches();
      branchName = branches.find((b) => b.id === scopeBranchId)?.name ?? null;
    }

    const access = resolveAiAccess({ session: branchSession, branchName, scopeBranchId });

    //  سياقُ الصفحة **بعد** بناء الإذن وبلا أثرٍ فيه: `resolveAiAccess` لا
    //  تراه أصلاً، فمسارٌ ملفَّق لا يوسّع نطاقاً ولا يفتح أداةً ولا يغيّر
    //  وضعاً. والتنظيفُ في الخادم لا في العميل (المرحلة ٢).
    const page = resolvePageContext(pagePath);

    //  **وصلةُ قدرات القراءة**: التطبيقُ نفسُه والطلبُ الحقيقيُّ بجلسته.
    //  فما يناديه المساعدُ يمرّ بالمعالِج نفسِه الذي يفتحه الموظّفُ بيده
    //  — ولا نسخةَ ثانية من الصلاحية تُكتب له.
    const result = await aiChat(access, history, undefined, undefined, page, { app, source: req });

    // أثرٌ صغير لكلّ طلب: مَن سأل، من أي فرع، بأي وضع، وهل مُنح المال،
    // وأسماءُ الأدوات التي نُفِّذت وعددُها. **ولا وسائطَ ولا نتائج ولا رمزَ
    // مريض ولا اسمَ ولا تشخيصَ ولا نصَّ سؤالٍ ولا جواب** — السجلّ للمساءلة
    // لا للأرشفة، وأرشفةُ محتوى العيادة في سجلّ تدقيقٍ تسريبٌ بابٌ آخر.
    // (يُكتب بعد النداء ليحمل الأدوات؛ وهو «أطلق وانسَ» فلا يؤخّر الردّ.)
    const toolNames = result.ok ? (result.value.tools?.names ?? []) : [];
    const knowledgeIds = result.ok ? (result.value.knowledge ?? []).map((k) => k.id) : [];
    logAudit({
      entityType: "ai_chat",
      entityId: access.userId ?? 0,
      action: access.mode,
      userId: access.userId,
      userName: branchSession?.displayName ?? null,
      branchId: access.branchId,
      newValues: {
        mode: access.mode,
        financeAllowed: access.canUseFinance,
        ...(access.financeScopeMissing ? { financeScopeMissing: true } : {}),
        ...(toolNames.length
          ? { toolNames: toolNames.filter((n, i) => toolNames.indexOf(n) === i), toolCount: toolNames.length }
          : {}),
        //  أرقامُ مقالاتٍ فقط — بلا عنوانٍ ولا نصّ، تماماً كأسماء الأدوات.
        ...(knowledgeIds.length ? { knowledgeIds, knowledgeCount: knowledgeIds.length } : {}),
      },
      ipAddress: req.ip ?? null,
      userAgent: req.get?.("user-agent") ?? null,
    });

    //  ══ سجلُّ المحادثة — **قرارُ المالك ٢٠٢٦-٠٩-٢١، يعكس قاعدةً موثَّقة** ══
    //  القسمُ ٤.n يقول «**ولا محادثةٌ عادية تُحفَظ أبداً**»؛ سأل المالكُ لماذا
    //  ثمّ قرّر الحفظ ليقرأ ما يكتبه الموظّفون. فصار التبادلُ يُحفَظ في
    //  `ai_chat_conversations` (٠٨٤) تسعين يوماً — **ولا حرفَ يتغيّر في سطر
    //  التدقيق أعلاه**: ذاك يبقى للمساءلة بلا نصّ، وهذا هو السجلُّ المقروء.
    //
    //  **و«أطلق وانسَ» كما هو `logAudit`**: بلا `await`، وبمصيدةٍ صريحة —
    //  فشلُ كتابةٍ في السجلّ لا يجوز أن يُضيّع على الموظّف جواباً بين يديه.
    //  ويُكتب **بعد** فحص `result.ok`: لا يُحفَظ صفٌّ لجوابٍ لم يقع أصلاً.
    if (result.ok && access.userId) {
      recordExchange({
        conversationId,
        userId: access.userId,
        userName: branchSession?.displayName ?? null,
        userRole: typeof branchSession?.role === "string" ? branchSession.role : null,
        branchId: access.branchId,
        branchName,
        mode: access.mode,
        //  المسارُ **بعد تنظيف الخادم** لا كما وصل من العميل.
        pagePath: page?.path ?? null,
        //  آخرُ سؤالِ مستخدمٍ في التاريخ المُرسَل — لا التاريخُ كلُّه، وإلّا
        //  تكرّرت الرسائلُ القديمة صفّاً بعد صفّ مع كلّ طلب.
        question: lastUserQuestion(history),
        answer: result.value.reply,
        toolNames: toolNames.filter((n, i) => toolNames.indexOf(n) === i),
        knowledgeIds,
      }).catch((e) => console.error("[AiChatLog] record failed:", e?.message ?? e));
    }

    if (!result.ok) {
      const status = result.reason === "disabled" ? 503 : result.reason === "rate_limit" ? 429 : 502;
      return res.status(status).json({ error: result.message, reason: result.reason });
    }
    //  ══ ردٌّ صريحُ الحقول — **لا `tools` الخام إلى العميل أبداً** ═════════
    //  `result.value` يحمل `tools.names` (أسماءُ أدواتٍ تقنية: patient_lookup،
    //  financial_summary…) لأجل سطر التدقيق أعلاه وحده. بثُّه كما هو للمتصفّح
    //  كان يسرّب تلك الأسماء إلى أدوات المطوّر — بلا أن تعرضها الواجهة، لكنها
    //  تصل الشبكة. `toolsUsed` (مُترجَمةٌ عربياً، `chat.ts`) هو وحده ما يصل.
    const { tools: _rawTools, ...clientSafe } = result.value;
    res.json(clientSafe);
  });

  // Generates an Arabic narrative monthly report for a given branch/
  // month using Sonnet. Cached server-side per (branch, month) so
  // repeat opens don't re-bill. Admin can pick any branch; non-admin
  // is pinned to their own.
  app.post("/api/ai/monthly-report", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting;
    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح" });
    }
    const { month, branchId: requestedBranchId } = req.body ?? {};
    if (typeof month !== "string" || !/^\d{4}-\d{2}$/.test(month)) {
      return res.status(400).json({ error: "month مطلوب بصيغة YYYY-MM" });
    }
    // Prevent generating reports for the future — saves a wasted LLM
    // call on data that doesn't exist yet.
    const today = new Date();
    const todayMonth = `${today.getUTCFullYear()}-${String(today.getUTCMonth() + 1).padStart(2, "0")}`;
    if (month > todayMonth) {
      return res.status(400).json({ error: "لا يمكن توليد تقرير لشهر مستقبلي" });
    }

    let branchId: number | null;
    if (isAdmin) {
      branchId = typeof requestedBranchId === "number" ? requestedBranchId : null;
    } else {
      branchId = branchSession?.branchId ?? null;
    }

    let branchName: string | null = null;
    if (branchId) {
      const branches = await storage.getBranches();
      branchName = branches.find((b) => b.id === branchId)?.name ?? null;
    }

    const result = await getOrGenerateMonthlyReport({ branchId, branchName, month });
    if (!result.ok) {
      const status = result.reason === "disabled" ? 503 : result.reason === "rate_limit" ? 429 : 502;
      return res.status(status).json({ error: result.message, reason: result.reason });
    }
    res.json(result.value);
  });

  // Generates an Arabic draft reply to a patient survey response.
  // Output is for review only — the manager reads, edits, and sends
  // through whichever channel they prefer; we never auto-send.
  app.post("/api/ai/survey-reply", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess =
      isAdmin ||
      branchSession?.permissions?.canManageSurveys ||
      branchSession?.permissions?.canManageAccounting;
    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح" });
    }
    const { responseId } = req.body ?? {};
    const id = Number(responseId);
    if (!Number.isFinite(id)) {
      return res.status(400).json({ error: "responseId غير صالح" });
    }

    // Branch isolation: a non-admin must only generate replies for
    // surveys in their branch — otherwise they could read raw PII
    // from other branches via the AI's prompt input.
    if (!isAdmin && branchSession?.branchId) {
      const all = await storage.getSurveyResponses(branchSession.branchId);
      if (!all.some((r) => r.id === id)) {
        return res.status(403).json({ error: "هذا الاستبيان خارج نطاق فرعك" });
      }
    }

    const result = await generateSurveyReply({ responseId: id });
    if (!result.ok) {
      const status = result.reason === "disabled" ? 503 : result.reason === "rate_limit" ? 429 : 502;
      return res.status(status).json({ error: result.message, reason: result.reason });
    }
    res.json(result.value);
  });

  // Per-employee activity & accuracy aggregates over a window. Admin
  // only — surfaces who creates how many records, totals by type, and
  // anomaly-decision workload. Used by the admin dashboard to spot
  // employees who might need training (high anomaly involvement) or
  // employees doing the heavy lifting.
  app.get("/api/admin/employee-accuracy", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    if (!branchSession?.isAdmin) {
      return res.status(403).json({ error: "غير مصرح — مسؤول النظام فقط" });
    }
    const branchId = req.query.branchId ? Number(req.query.branchId) : undefined;

    // Reward cycle is a calendar month (Baghdad). `month=YYYY-MM` selects a
    // specific month; default is the current Baghdad month. Bounds are the
    // first and last day of that month as YYYY-MM-DD (storage builds the
    // Baghdad-timezone timestamps).
    const monthParam = typeof req.query.month === "string" && /^\d{4}-\d{2}$/.test(req.query.month)
      ? req.query.month
      : new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Baghdad" }).slice(0, 7);
    const [yy, mm] = monthParam.split("-").map(Number);
    const startDate = `${monthParam}-01`;
    const lastDay = new Date(Date.UTC(yy, mm, 0)).getUTCDate(); // day 0 of next month = last of this
    const endDate = `${monthParam}-${String(lastDay).padStart(2, "0")}`;

    const rows = await storage.getEmployeeAccuracy({ branchId, startDate, endDate });

    // Sort by score descending — highest performers first.
    const sorted = rows.slice().sort((a, b) => b.score - a.score);

    res.json({ month: monthParam, startDate, endDate, rows: sorted });
  });

  // Per-role monthly targets used by the performance scoring. Admin only.
  app.get("/api/admin/performance-targets", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    if (!branchSession?.isAdmin) {
      return res.status(403).json({ error: "غير مصرح — مسؤول النظام فقط" });
    }
    res.json(await storage.getPerformanceTargets());
  });

  app.put("/api/admin/performance-targets", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    if (!branchSession?.isAdmin) {
      return res.status(403).json({ error: "غير مصرح — مسؤول النظام فقط" });
    }
    const body = req.body;
    if (!body || typeof body !== "object") {
      return res.status(400).json({ error: "بيانات غير صالحة" });
    }
    const saved = await storage.setPerformanceTargets(body);
    res.json(saved);
  });

  // Smart accounting audit — periodic deep review across a 30/60/90-day
  // window. Distinct from /api/anomalies (which is per-transaction and
  // rule-based): this surfaces patterns Sonnet sees in distributions,
  // concentration, and timing. Cached 6h server-side so reopening the
  // page doesn't re-bill.
  app.post("/api/ai/smart-audit", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting;
    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح" });
    }
    const { windowDays: requestedWindow, branchId: requestedBranchId } = req.body ?? {};
    const windowDays = Math.max(7, Math.min(90, Number(requestedWindow) || 30));
    let branchId: number | null;
    if (isAdmin) {
      branchId = typeof requestedBranchId === "number" ? requestedBranchId : null;
    } else {
      branchId = branchSession?.branchId ?? null;
    }
    let branchName: string | null = null;
    if (branchId) {
      const branches = await storage.getBranches();
      branchName = branches.find((b) => b.id === branchId)?.name ?? null;
    }
    const result = await getOrGenerateSmartAudit({ branchId, branchName, windowDays });
    if (!result.ok) {
      const status = result.reason === "disabled" ? 503 : result.reason === "rate_limit" ? 429 : 502;
      return res.status(status).json({ error: result.message, reason: result.reason });
    }
    res.json(result.value);
  });

  // Inline guidance for an in-progress expense. Cheap and synchronous —
  // mostly rule-based; the AI escalation path is opt-in per request via
  // `useAi: true` so the default cost is zero. Used by the expense form
  // to display contextual hints under the description field.
  app.post("/api/guidance/expense", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting;
    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح" });
    }
    const { description, amount, category, useAi } = req.body ?? {};
    const input = {
      description: typeof description === "string" ? description : "",
      amount: Number(amount) || 0,
      category: typeof category === "string" ? category : null,
    };
    const ruleHints = getRuleBasedHints(input);
    if (!useAi) {
      return res.json({ hints: ruleHints, source: "rules" });
    }
    const aiResult = await getAiHints(input);
    if (!aiResult.ok) {
      return res.json({ hints: ruleHints, source: "rules", aiError: aiResult.reason });
    }
    // Merge — rules first (deterministic, more important), then AI.
    res.json({ hints: [...ruleHints, ...aiResult.value], source: "rules+ai" });
  });

  // ======================= ANOMALY DETECTION ROUTES =======================

  // Lists anomalies for the user's accessible branch(es). Pure rule-based,
  // no LLM call — cheap to refresh on every dashboard load.
  app.get("/api/anomalies", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting;
    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك بالوصول للتنبيهات" });
    }
    const branchId = enforceBranchAccess(req);
    const anomalies = await detectAnomalies(branchId);
    res.json(anomalies);
  });

  // Generates an Arabic AI explanation for a single anomaly. Hit on demand
  // when the user clicks "اشرح بالذكاء" so the cost is one Haiku call per
  // explicit request, not per page load.
  app.post("/api/ai/explain-anomaly", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting;
    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك" });
    }
    const anomaly = req.body?.anomaly as Anomaly | undefined;
    if (!anomaly || !anomaly.id || !anomaly.type) {
      return res.status(400).json({ error: "بيانات التنبيه ناقصة" });
    }
    // Defence in depth: a non-admin can't ask for an explanation of an
    // anomaly belonging to a different branch.
    if (!isAdmin && branchSession?.branchId && anomaly.branchId !== branchSession.branchId) {
      return res.status(403).json({ error: "غير مصرح" });
    }
    const result = await explainAnomaly(anomaly);
    if (!result.ok) {
      const status = result.reason === "disabled" ? 503 : result.reason === "rate_limit" ? 429 : 502;
      return res.status(status).json({ error: result.message, reason: result.reason });
    }
    res.json({ explanation: result.value });
  });

  // Records the accountant's decision on a specific anomaly. The detector
  // consults these decisions on its next run and skips matching anomalies,
  // so the accountant doesn't keep seeing alerts they've already handled.
  app.post("/api/anomalies/decisions", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting;
    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك" });
    }
    const { anomalyType, sourceType, sourceId, decision, reason, branchId: bodyBranchId } = req.body ?? {};
    if (!anomalyType || !sourceType || !sourceId || !decision) {
      return res.status(400).json({ error: "بيانات القرار ناقصة" });
    }
    if (!["reviewed", "not_error"].includes(decision)) {
      return res.status(400).json({ error: "نوع القرار غير صالح" });
    }
    // Non-admins can only record decisions for their own branch.
    const enforcedBranch = isAdmin ? (bodyBranchId ?? null) : branchSession?.branchId ?? null;
    const created = await storage.recordAnomalyDecision({
      anomalyType,
      sourceType,
      sourceId: parseInt(sourceId),
      decision,
      reason: reason ?? null,
      branchId: enforcedBranch,
      userId: branchSession?.userId ?? null,
    });
    res.json(created);
  });

  // Lists active (non-expired) anomaly decisions for the requester's
  // scope. Used by the "قرارات سابقة" section under anomalies so the
  // accountant can see what they've already cleared and undo if needed.
  app.get("/api/anomalies/decisions", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting;
    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك" });
    }
    const branchId = isAdmin ? undefined : branchSession?.branchId ?? undefined;
    const list = await storage.getActiveAnomalyDecisionsWithDetails(branchId);
    res.json(list);
  });

  // Undoes a previously-recorded decision so the anomaly resurfaces on
  // the next refresh. Branch-isolated.
  app.delete("/api/anomalies/decisions/:id", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting;
    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك" });
    }
    const id = parseInt(req.params.id);
    if (!Number.isFinite(id)) {
      return res.status(400).json({ error: "معرّف غير صالح" });
    }
    const ok = await storage.deleteAnomalyDecision(
      id,
      isAdmin ? null : branchSession?.branchId ?? null
    );
    if (!ok) {
      return res.status(404).json({ error: "القرار غير موجود أو خارج نطاقك" });
    }
    res.json({ ok: true });
  });

  // ==================== FOLLOW-UP CALL REMINDERS ====================
  //
  // Reminders to call physiotherapy patients who stopped coming (>= 7 days
  // since last visit). Branch-isolated: non-admins see only their own branch.
  // Anyone who can view patients can read and record outcomes; recording an
  // outcome marks the episode handled so it leaves the active list. All branch
  // members (and admin) can edit/delete notes within their scope.

  // Active reminders (un-handled stop-episodes).
  app.get("/api/follow-ups", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canViewPatients;
    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك بالوصول للتذكيرات" });
    }
    const branchId = enforceBranchAccess(req);
    const reminders = await computeActiveReminders(branchId);
    //  الرمز الحالي يأتي من الصفّ نفسه، والأسماء البديلة دفعةً واحدة —
    //  فيبحث الموظّف هنا برمزٍ كما يبحث في السجلّ.
    const aliasByPatient = await aliasCodesByPatient(reminders.map((r) => r.patientId));
    res.json(reminders.map((r) => ({
      ...r,
      ...(aliasByPatient.has(r.patientId)
        ? { aliasCodes: aliasByPatient.get(r.patientId) } : {}),
    })));
  });

  // Handled history (reviewable record of logged calls).
  app.get("/api/follow-ups/history", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canViewPatients;
    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك" });
    }
    const branchId = isAdmin ? undefined : branchSession?.branchId ?? undefined;
    const list = await storage.getFollowUpHistory(branchId);
    const aliasByPatient = await aliasCodesByPatient(list.map((r) => r.patientId));
    res.json(list.map((r) => ({
      ...r,
      ...(aliasByPatient.has(r.patientId)
        ? { aliasCodes: aliasByPatient.get(r.patientId) } : {}),
    })));
  });

  // Logs a call outcome → marks the current stop-episode handled. The anchor
  // (last visit) and branch are re-derived server-side from the DB so a stale
  // or forged client value can't suppress the wrong episode.
  app.post("/api/follow-ups", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canViewPatients;
    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك" });
    }
    const patientId = parseInt(req.body?.patientId);
    const outcomeNote = typeof req.body?.outcomeNote === "string" ? req.body.outcomeNote.trim() : "";
    if (!Number.isFinite(patientId) || !outcomeNote) {
      return res.status(400).json({ error: "بيانات المتابعة ناقصة" });
    }
    const snapshot = await getReminderSnapshot(patientId);
    if (!snapshot) {
      return res.status(409).json({ error: "المريض ليس تذكيراً نشطاً صالحاً" });
    }
    // Non-admins can only log calls for their own branch.
    if (!isAdmin && snapshot.branchId !== branchSession?.branchId) {
      return res.status(403).json({ error: "غير مصرح لك بهذا الفرع" });
    }
    const created = await storage.createFollowUpCall({
      patientId,
      branchId: snapshot.branchId,
      lastVisitAnchor: snapshot.lastVisit,
      outcomeNote,
      createdBy: branchSession?.userId ?? null,
    });
    res.json(created);
  });

  // Edits a saved outcome note. Branch-isolated for non-admins.
  app.patch("/api/follow-ups/:id", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canViewPatients;
    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك" });
    }
    const id = parseInt(req.params.id);
    const outcomeNote = typeof req.body?.outcomeNote === "string" ? req.body.outcomeNote.trim() : "";
    if (!Number.isFinite(id) || !outcomeNote) {
      return res.status(400).json({ error: "بيانات غير صالحة" });
    }
    const updated = await storage.updateFollowUpNote(
      id,
      outcomeNote,
      isAdmin ? null : branchSession?.branchId ?? null
    );
    if (!updated) {
      return res.status(404).json({ error: "الملاحظة غير موجودة أو خارج نطاقك" });
    }
    res.json(updated);
  });

  // Deletes a handled record → the reminder re-arms if the patient is still
  // stopped. Branch-isolated for non-admins.
  app.delete("/api/follow-ups/:id", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canViewPatients;
    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك" });
    }
    const id = parseInt(req.params.id);
    if (!Number.isFinite(id)) {
      return res.status(400).json({ error: "معرّف غير صالح" });
    }
    const ok = await storage.deleteFollowUpCall(
      id,
      isAdmin ? null : branchSession?.branchId ?? null
    );
    if (!ok) {
      return res.status(404).json({ error: "الملاحظة غير موجودة أو خارج نطاقك" });
    }
    res.json({ ok: true });
  });

  // ======================= AI MEMORY NOTES ROUTES =======================
  // Manager-curated context that the AI explainer uses to ground its
  // explanations. The accountant can READ these (so they understand which
  // notes shaped a given explanation), but only admin can write.

  app.get("/api/ai-notes", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    const isAdmin = branchSession?.isAdmin;
    const canAccess = isAdmin || branchSession?.permissions?.canManageAccounting;
    if (!canAccess) {
      return res.status(403).json({ error: "غير مصرح لك" });
    }
    const branchId = enforceBranchAccess(req);
    const includeInactive = req.query.includeInactive === "true";
    const list = await storage.getAiMemoryNotes(branchId, !includeInactive);
    res.json(list);
  });

  app.post("/api/ai-notes", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    if (!branchSession?.isAdmin) {
      return res.status(403).json({ error: "فقط المسؤول يمكنه إضافة ملاحظات للذاكرة" });
    }
    try {
      const data = insertAiMemoryNoteSchema.parse({
        ...req.body,
        createdBy: branchSession?.userId ?? null,
      });
      const created = await storage.createAiMemoryNote(data);
      res.json(created);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.patch("/api/ai-notes/:id", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    if (!branchSession?.isAdmin) {
      return res.status(403).json({ error: "فقط المسؤول يمكنه تعديل الملاحظات" });
    }
    try {
      const id = parseInt(req.params.id);
      const data = insertAiMemoryNoteSchema.partial().parse(req.body);
      const updated = await storage.updateAiMemoryNote(id, data);
      res.json(updated);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete("/api/ai-notes/:id", isAuthenticated, async (req: any, res) => {
    const branchSession = (req.session as any).branchSession;
    if (!branchSession?.isAdmin) {
      return res.status(403).json({ error: "فقط المسؤول يمكنه حذف الملاحظات" });
    }
    const id = parseInt(req.params.id);
    await storage.deleteAiMemoryNote(id);
    res.json({ success: true });
  });

  // ======================= TREATMENT PLAN ROUTES =======================
  //
  //  ══ **الخطةُ في نطاق الملفّ، والإصاباتُ بصلاحية تعديل المريض، وكلُّ كتابةٍ بأثر** (§4.ar البند ٨) ══
  //  كانت النقاطُ الأربع بلا حارس فرع (أيُّ موظّفٍ يقرأ ويعدّل ويحذف خطةَ مريضِ أيّ فرع)، و`PUT` تقبل الجسمَ كما هو
  //  (فتنقل الخطةَ إلى مريضٍ أو فرعٍ آخر)، والإنشاءُ والتعديلُ يعيدان كتابةَ إصابات **ملفّ المريض** بصلاحية الخطط
  //  وحدها وبلا سطرِ تدقيق. فصار:
  //   · القراءةُ بـ`canViewPatients` والكتابةُ بـ`canManageTreatmentPlans` — **وكلاهما في نطاق الملفّ** (`reachesPatient`:
  //     فرعُ التسجيل أو فرعٌ أُتيح له، ترحيل ٠٨٠)؛
  //   · `PUT` تكتب حقولَ الخطة السريرية وحدها — لا `patientId` ولا `branchId` ولا المعالِج؛
  //   · مزامنةُ الإصابات إلى الملفّ **بـ`canEditPatients`** (بابُ تعديل المريض نفسُه) — ومَن لا يملكها تُحفَظ خطتُه
  //     ويبقى الملفُّ كما هو، ويُقال له ذلك في الردّ (`injuriesSynced: false`)؛
  //   · وكلُّ إنشاءٍ وتعديلٍ وحذفٍ ومزامنةٍ يُكتب في `audit_log` بالقديم والجديد.
  const planFields = insertTreatmentPlanSchema
    .omit({ patientId: true, branchId: true, therapistId: true, therapistName: true })
    .partial();
  const canEditPatientFile = (req: any) => {
    const bs = (req.session as any)?.branchSession;
    return Boolean(bs?.isAdmin) || Boolean(bs?.permissions?.canEditPatients);
  };
  const actorOfReq = (req: any) => {
    const bs = (req.session as any)?.branchSession;
    return { userId: bs?.userId ?? null, userName: bs?.displayName ?? null };
  };
  const loadPlan = async (id: number) => {
    const r = await db.execute(sql`SELECT * FROM treatment_plans WHERE id = ${id}`);
    return (r.rows ?? [])[0] as any;
  };
  /** يكتب إصاباتِ الخطة على ملفّ المريض — بصلاحية تعديله وحدها، وبسطر تدقيقٍ بالقديم والجديد. */
  //  `null` = لا إصاباتَ في الطلب · `true` = الملفُّ مطابق · `false` = **أُسقطت لغياب صلاحية تعديل المريض** (تُقال للموظّف).
  const syncPlanInjuries = async (req: any, patient: Patient, injuriesJson: unknown, planId: number): Promise<boolean | null> => {
    if (injuriesJson === undefined || injuriesJson === null || injuriesJson === "") return null;
    let parsed: unknown;
    try { parsed = JSON.parse(String(injuriesJson)); } catch { return null; }
    if (!Array.isArray(parsed)) return null;
    if (!canEditPatientFile(req)) return parsed.length > 0 ? false : null;
    const injuryType = parsed.map((e: any) => e?.type).filter(Boolean).join("، ");
    const injuryArea = parsed.map((e: any) => e?.area).filter(Boolean).join("، ");
    const before = { injuries: patient.injuries ?? null, injuryType: patient.injuryType ?? null, injuryArea: patient.injuryArea ?? null };
    const after = { injuries: String(injuriesJson), injuryType, injuryArea };
    //  §4.hg — بمعنى الأرقام: إصاباتٌ عادت من الواجهة بأرقامٍ لاتينية ولم تتغيّر لا تُكتب ولا تُدقَّق.
    if (sameJsonMeaning(before, after)) return true;
    await storage.updatePatient(patient.id, after);
    await logAudit({
      entityType: "patient", entityId: patient.id, action: "update", ...actorOfReq(req),
      branchId: patient.branchId ?? null, oldValues: before, newValues: after,
      ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
      notes: `تحديث إصابات المريض من الخطة العلاجية #${planId}`,
    });
    return true;
  };

  app.get("/api/patients/:patientId/treatment-plans", isAuthenticated, async (req, res) => {
    try {
      const permissions = getPermissions(req);
      if (!permissions.canViewPatients) {
        return res.status(403).json({ message: "غير مصرح لك بعرض المرضى" });
      }
      const patientId = parseInt(req.params.patientId);
      const patient = await storage.getPatient(patientId);
      if (!patient) return res.status(404).json({ message: "المريض غير موجود" });
      if (!(await reachesPatient(req, patient))) {
        return res.status(403).json({ message: "غير مصرح لك بهذا المريض" });
      }
      const plans = await storage.getTreatmentPlans(patientId);
      res.json(plans);
    } catch (err) {
      res.status(500).json({ message: "فشل في جلب الخطط العلاجية" });
    }
  });

  app.post("/api/patients/:patientId/treatment-plans", isAuthenticated, async (req, res) => {
    try {
      const permissions = getPermissions(req);
      if (!permissions.canManageTreatmentPlans) {
        return res.status(403).json({ message: "غير مصرح لك بإدارة الخطط العلاجية" });
      }

      const patientId = parseInt(req.params.patientId);
      const patient = await storage.getPatient(patientId);
      if (!patient) {
        return res.status(404).json({ message: "المريض غير موجود" });
      }
      if (!(await reachesPatient(req, patient))) {
        return res.status(403).json({ message: "غير مصرح لك بهذا المريض" });
      }

      const branchSession = (req.session as any).branchSession;
      const parsed = insertTreatmentPlanSchema.parse({
        ...planFields.parse(req.body ?? {}),
        patientId,
        branchId: patient.branchId,
        therapistId: branchSession?.userId || null,
        therapistName: branchSession?.displayName || null,
      });
      const plan = await storage.createTreatmentPlan(parsed);
      await logAudit({
        entityType: "treatment_plan", entityId: plan.id, action: "create", ...actorOfReq(req),
        branchId: plan.branchId ?? null, newValues: plan,
        ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        notes: `إنشاء خطة علاجية للمريض #${patientId}`,
      });
      const injuriesSynced = await syncPlanInjuries(req, patient, req.body?.injuries, plan.id);
      res.json({ ...plan, injuriesSynced });
    } catch (err) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0].message });
      }
      res.status(500).json({ message: "فشل في إنشاء الخطة العلاجية" });
    }
  });

  app.put("/api/treatment-plans/:id", isAuthenticated, async (req, res) => {
    try {
      const permissions = getPermissions(req);
      //  والمشرفُ العام يعدّل الخطّةَ القديمة ويحذفها (طلبُ المالك ٢٠٢٦-١٠-٠٧، §4.cm).
      if (!(permissions.canManageTreatmentPlans || (permissions as any).canSupervisePhysio)) {
        return res.status(403).json({ message: "غير مصرح لك بإدارة الخطط العلاجية" });
      }

      const id = parseInt(req.params.id);
      const existing = await loadPlan(id);
      if (!existing) return res.status(404).json({ message: "الخطة غير موجودة" });
      const patient = await storage.getPatient(Number(existing.patient_id));
      if (!patient || !(await reachesPatient(req, patient))) {
        return res.status(403).json({ message: "غير مصرح لك بهذا المريض" });
      }
      //  حقولُ الخطة السريرية وحدها — المريضُ والفرعُ والمعالِجُ لا تُنقَل من هنا.
      const patch = planFields.parse(req.body ?? {});
      const plan = await storage.updateTreatmentPlan(id, patch);
      await logAudit({
        entityType: "treatment_plan", entityId: id, action: "update", ...actorOfReq(req),
        branchId: plan.branchId ?? null,
        oldValues: Object.fromEntries(Object.keys(patch).map((k) => [k, (existing as any)[k.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase())] ?? null])),
        newValues: patch,
        ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        notes: `تعديل الخطة العلاجية #${id}`,
      });
      const injuriesSynced = await syncPlanInjuries(req, patient, req.body?.injuries, id);
      res.json({ ...plan, injuriesSynced });
    } catch (err) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0].message });
      }
      res.status(500).json({ message: "فشل في تحديث الخطة العلاجية" });
    }
  });

  app.delete("/api/treatment-plans/:id", isAuthenticated, async (req, res) => {
    try {
      const permissions = getPermissions(req);
      //  والمشرفُ العام يعدّل الخطّةَ القديمة ويحذفها (طلبُ المالك ٢٠٢٦-١٠-٠٧، §4.cm).
      if (!(permissions.canManageTreatmentPlans || (permissions as any).canSupervisePhysio)) {
        return res.status(403).json({ message: "غير مصرح لك بإدارة الخطط العلاجية" });
      }

      const id = parseInt(req.params.id);
      const existing = await loadPlan(id);
      if (!existing) return res.status(404).json({ message: "الخطة غير موجودة" });
      const patient = await storage.getPatient(Number(existing.patient_id));
      if (!patient || !(await reachesPatient(req, patient))) {
        return res.status(403).json({ message: "غير مصرح لك بهذا المريض" });
      }
      await storage.deleteTreatmentPlan(id);
      await logAudit({
        entityType: "treatment_plan", entityId: id, action: "delete", ...actorOfReq(req),
        branchId: existing.branch_id ?? null, oldValues: existing,
        ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        notes: `حذف الخطة العلاجية #${id} للمريض #${existing.patient_id}`,
      });
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ message: "فشل في حذف الخطة العلاجية" });
    }
  });

  // ======================= SURVEY ROUTES =======================

  app.get("/api/survey-templates", isAuthenticated, async (req, res) => {
    try {
      const templates = await storage.getSurveyTemplates();
      res.json(templates);
    } catch (err) {
      res.status(500).json({ message: "فشل في جلب قوالب الاستبيانات" });
    }
  });

  app.get("/api/survey-templates/:id/questions", isAuthenticated, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const questions = await storage.getSurveyQuestions(id);
      res.json(questions);
    } catch (err) {
      res.status(500).json({ message: "فشل في جلب الأسئلة" });
    }
  });

  //  **قراءةُ الاستبيانات بمفتاحها** (قرارُ المالك ٢٠٢٦-٠٩-٣٠، تدقيقُ لوحة الصلاحيات): كانت تُقرأ
  //  لكلّ مسجَّل. «إدارة الاستبيانات» تفتحها — وصفحةُ «الإحصائيات» تقرأ القائمةَ نفسَها
  //  بمفتاح «عرض التقارير» (كبقيّة نقاطها)، فهو يفتح القائمةَ والنتائجَ المجمَّعة وحدَهما.
  const maySurveys = (req: any, alsoReports: boolean): boolean => {
    const bs = req.session?.branchSession;
    if (bs?.isAdmin) return true;
    if (bs?.permissions?.canManageSurveys === true) return true;
    return alsoReports && bs?.permissions?.canViewReports === true;
  };
  const surveyDenied = (res: any) => res.status(403).json({ message: "غير مصرح لك بالاستبيانات" });

  app.get("/api/survey-responses", isAuthenticated, async (req, res) => {
    if (!maySurveys(req, true)) return surveyDenied(res);
    try {
      const branchSession = (req.session as any).branchSession;
      const branchId = req.query.branchId ? Number(req.query.branchId) : undefined;
      const filterBranch = branchSession?.isAdmin ? branchId : branchSession?.branchId;
      const responses = await storage.getSurveyResponses(filterBranch);
      res.json(responses);
    } catch (err) {
      res.status(500).json({ message: "فشل في جلب الاستبيانات" });
    }
  });

  app.get("/api/survey-responses/patient/:patientId", isAuthenticated, async (req, res) => {
    if (!maySurveys(req, false)) return surveyDenied(res);
    try {
      const patientId = parseInt(req.params.patientId);
      //  وملفُّ مريضٍ من فرعٍ آخر لا يُقرأ برقمه — كان بلا فحصِ فرعٍ إطلاقاً.
      const sp = await storage.getPatient(patientId);
      if (!sp) return res.status(404).json({ message: "المريض غير موجود" });
      if (!(await reachesPatient(req, sp))) return res.status(403).json({ message: "غير مصرح لك بهذا الفرع" });
      const responses = await storage.getSurveyResponsesByPatient(patientId);
      res.json(responses);
    } catch (err) {
      res.status(500).json({ message: "فشل في جلب استبيانات المريض" });
    }
  });

  app.post("/api/survey-responses", isAuthenticated, async (req, res) => {
    try {
      const permissions = getPermissions(req);
      const branchSession = (req.session as any).branchSession;
      if (!permissions.canManageSurveys && !branchSession?.isAdmin) {
        return res.status(403).json({ message: "غير مصرح لك بإدارة الاستبيانات" });
      }

      const { templateId, patientId, branchId, answers, notes } = req.body;

      const questions = await storage.getSurveyQuestions(templateId);
      let totalScore = 0;
      let maxScore = 0;

      for (const q of questions) {
        if (q.questionType === "rating") {
          maxScore += 10;
          const answer = answers?.find((a: any) => a.questionId === q.id);
          if (answer?.ratingValue) {
            totalScore += answer.ratingValue;
          }
        }
      }

      const percentage = maxScore > 0 ? Math.round((totalScore / maxScore) * 100) : 0;

      const response = await storage.createSurveyResponse({
        templateId,
        patientId,
        branchId,
        surveyorId: branchSession?.userId || null,
        surveyorName: branchSession?.displayName || null,
        totalScore,
        maxScore,
        percentage,
        notes: notes || null,
      });

      if (answers && Array.isArray(answers)) {
        for (const answer of answers) {
          await storage.createSurveyAnswer({
            responseId: response.id,
            questionId: answer.questionId,
            ratingValue: answer.ratingValue || null,
            textValue: answer.textValue || null,
            boolValue: answer.boolValue ?? null,
          });
        }
      }

      res.json(response);
    } catch (err) {
      console.error("Survey submission error:", err);
      res.status(500).json({ message: "فشل في حفظ الاستبيان" });
    }
  });

  app.get("/api/survey-responses/:id/answers", isAuthenticated, async (req, res) => {
    if (!maySurveys(req, false)) return surveyDenied(res);
    try {
      const id = parseInt(req.params.id);
      //  إجاباتُ استبيانٍ من فرعٍ آخر لا تُقرأ برقمها — كانت بلا فحصِ فرعٍ إطلاقاً.
      //  تصل إن كان الاستبيانُ في فرعٍ من فروع الجلسة (كقائمة الصفحة) أو كان
      //  الملفُّ يصلها (كنقطة استبيانات المريض). وغيرُ ذلك 404 لا يكشف وجودَه.
      const response = await storage.getSurveyResponse(id);
      if (!response) return res.status(404).json({ message: "الاستبيان غير موجود" });
      const allowed = accessibleBranchesFor(req);
      if (allowed !== null && !allowed.includes(response.branchId)
          && !(await reachesPatient(req, await storage.getPatient(response.patientId)))) {
        return res.status(404).json({ message: "الاستبيان غير موجود" });
      }
      const answers = await storage.getSurveyAnswers(id);
      res.json(answers);
    } catch (err) {
      res.status(500).json({ message: "فشل في جلب الإجابات" });
    }
  });

  app.get("/api/survey-results", isAuthenticated, async (req, res) => {
    if (!maySurveys(req, true)) return surveyDenied(res);
    try {
      const branchSession = (req.session as any).branchSession;
      const branchId = req.query.branchId ? Number(req.query.branchId) : undefined;
      const filterBranch = branchSession?.isAdmin ? branchId : branchSession?.branchId;
      const responses = await storage.getSurveyResponses(filterBranch);
      const templates = await storage.getSurveyTemplates();

      const results = templates.map(template => {
        const templateResponses = responses.filter(r => r.templateId === template.id);
        const avgPercentage = templateResponses.length > 0
          ? Math.round(templateResponses.reduce((sum, r) => sum + (r.percentage || 0), 0) / templateResponses.length)
          : 0;
        return {
          templateId: template.id,
          templateName: template.name,
          targetType: template.targetType,
          count: templateResponses.length,
          avgPercentage,
        };
      });

      res.json(results);
    } catch (err) {
      res.status(500).json({ message: "فشل في جلب النتائج" });
    }
  });

  // ======================= SEED DATA =======================

  // Seed initial branches
  const branchesList = await storage.getBranches();
  if (branchesList.length === 0) {
    const bNames = ["بغداد", "كربلاء", "ذي قار", "الموصل", "كركوك"];
    for (const name of bNames) {
      await storage.createBranch({ name, location: name });
    }
  }

  // Seed survey templates
  const existingTemplates = await storage.getSurveyTemplates();
  if (existingTemplates.length === 0) {
    const t1 = await storage.createSurveyTemplate({
      name: "تقييم خدمات الأطراف الصناعية",
      description: "Prosthetics Services Assessment",
      targetType: "prosthetics",
      isActive: true,
    });
    const prosthQ = [
      { order: 1, cat: "comfort", ar: "ما مدى راحتك عند استخدام الطرف الصناعي؟", en: "How comfortable is the prosthetic device?" },
      { order: 2, cat: "comfort", ar: "هل يناسب الطرف الصناعي حجم ووزن جسمك؟", en: "Does the prosthetic fit your body size and weight?" },
      { order: 3, cat: "function", ar: "ما مدى سهولة المشي أو الحركة بالطرف الصناعي؟", en: "How easy is walking/movement with the prosthetic?" },
      { order: 4, cat: "function", ar: "هل يساعدك الطرف الصناعي على أداء أنشطتك اليومية؟", en: "Does the prosthetic help with daily activities?" },
      { order: 5, cat: "appearance", ar: "ما مدى رضاك عن مظهر الطرف الصناعي؟", en: "How satisfied are you with the prosthetic appearance?" },
      { order: 6, cat: "durability", ar: "ما مدى متانة وجودة الطرف الصناعي؟", en: "How durable and high-quality is the prosthetic?" },
      { order: 7, cat: "service", ar: "ما مدى رضاك عن خدمة الفريق الطبي أثناء القياس والتركيب؟", en: "How satisfied are you with the medical team during fitting?" },
      { order: 8, cat: "service", ar: "هل تلقيت تعليمات كافية لاستخدام الطرف الصناعي؟", en: "Did you receive sufficient instructions for prosthetic use?" },
      { order: 9, cat: "pain", ar: "هل قل مستوى الألم بعد استخدام الطرف الصناعي؟", en: "Has pain decreased after using the prosthetic?" },
      { order: 10, cat: "overall", ar: "بشكل عام، ما مدى رضاك عن الخدمة المقدمة؟", en: "Overall, how satisfied are you with the service?" },
    ];
    for (const q of prosthQ) {
      await storage.createSurveyQuestion({ templateId: t1.id, questionText: q.ar, questionTextEn: q.en, questionOrder: q.order, questionType: "rating", category: q.cat });
    }

    const t2 = await storage.createSurveyTemplate({
      name: "تقييم خدمات العلاج الطبيعي",
      description: "Physiotherapy Services Assessment",
      targetType: "physiotherapy",
      isActive: true,
    });
    const physioQ = [
      { order: 1, cat: "treatment", ar: "ما مدى فعالية جلسات العلاج الطبيعي في تحسين حالتك؟", en: "How effective were physiotherapy sessions in improving your condition?" },
      { order: 2, cat: "treatment", ar: "هل شعرت بتحسن ملموس بعد الجلسات؟", en: "Did you feel noticeable improvement after sessions?" },
      { order: 3, cat: "therapist", ar: "ما مدى كفاءة المعالج الطبيعي؟", en: "How competent was the physiotherapist?" },
      { order: 4, cat: "therapist", ar: "هل أوضح لك المعالج خطة العلاج وأهدافها؟", en: "Did the therapist explain the treatment plan and goals?" },
      { order: 5, cat: "communication", ar: "ما مدى تواصل الفريق الطبي معك أثناء العلاج؟", en: "How well did the medical team communicate during treatment?" },
      { order: 6, cat: "equipment", ar: "ما مدى رضاك عن الأجهزة والمعدات المستخدمة؟", en: "How satisfied are you with the equipment used?" },
      { order: 7, cat: "environment", ar: "ما مدى نظافة وتنظيم قاعة العلاج؟", en: "How clean and organized was the treatment room?" },
      { order: 8, cat: "scheduling", ar: "ما مدى ملاءمة مواعيد الجلسات لجدولك؟", en: "How suitable were session timings for your schedule?" },
      { order: 9, cat: "results", ar: "هل تحققت أهداف العلاج المتوقعة؟", en: "Were expected treatment goals achieved?" },
      { order: 10, cat: "overall", ar: "بشكل عام، ما مدى رضاك عن خدمة العلاج الطبيعي؟", en: "Overall, how satisfied are you with the physiotherapy service?" },
    ];
    for (const q of physioQ) {
      await storage.createSurveyQuestion({ templateId: t2.id, questionText: q.ar, questionTextEn: q.en, questionOrder: q.order, questionType: "rating", category: q.cat });
    }

    const t3 = await storage.createSurveyTemplate({
      name: "تقييم عام للفرع",
      description: "General Branch Assessment",
      targetType: "general",
      isActive: true,
    });
    const generalQ = [
      { order: 1, cat: "reception", ar: "ما مدى رضاك عن استقبال الموظفين؟", en: "How satisfied are you with staff reception?" },
      { order: 2, cat: "waiting", ar: "هل كان وقت الانتظار مناسباً؟", en: "Was the waiting time reasonable?" },
      { order: 3, cat: "cleanliness", ar: "ما مدى نظافة المركز؟", en: "How clean was the center?" },
      { order: 4, cat: "facilities", ar: "ما مدى جودة المرافق والتجهيزات؟", en: "How good were the facilities and equipment?" },
      { order: 5, cat: "overall", ar: "هل تنصح الآخرين بمراجعة هذا المركز؟", en: "Would you recommend this center to others?" },
    ];
    for (const q of generalQ) {
      await storage.createSurveyQuestion({ templateId: t3.id, questionText: q.ar, questionTextEn: q.en, questionOrder: q.order, questionType: "rating", category: q.cat });
    }

    console.log("Survey templates seeded successfully");
  }

  // Register accounting v2 routes (chart of accounts, journal, reports, audit)
  registerAccountingV2Routes(app, isAuthenticated);

  // Register session tracking routes (daily device counts + monthly targets)
  registerSessionTrackingRoutes(app, isAuthenticated);

  // Register prosthetic/medical-support manufacturing routes
  registerManufacturingRoutes(app, isAuthenticated);
  registerLateCapRoutes(app, isAuthenticated);

  // Register doctor medical-examination routes (معاينة الطبيب)
  registerMedicalRoutes(app, isAuthenticated);
  registerMedicalReviewRoutes(app, isAuthenticated);

  // Device episodes (حلقات أجهزة المريض): start a new device on an existing
  // specialty thread, list them, cancel one before manufacturing begins.
  registerDeviceEpisodeRoutes(app, isAuthenticated);
  //  «استمارة المراجع» مكتملةً لكلّ جهاز — للعرض والطباعة (§4.cq، ملاحظاتُ المالك ٢٠٢٦-١٠-٠٨).
  registerIntakeSheetRoutes(app, isAuthenticated);
  //  «استمارة مراجع — علاج طبيعي» مكتملةً (§4.da — المرحلةُ الثالثة): قراءةٌ محضة للعرض والطباعة.
  registerPhysioSheetRoutes(app, isAuthenticated);
  //  المنقطعون عن العلاج الطبيعي بعد ١–٣ جلسات (§4.fs) — يقرؤه المساعدُ بجلسة السائل.
  registerPhysioDropoutRoutes(app, isAuthenticated);
  registerNewPatientsReportRoutes(app, isAuthenticated); // §4.kj — هل باشر كلُّ مريضٍ جديد وكم دفع ومتى سُجّل
  registerPhysioAttendanceRoutes(app, isAuthenticated); // §4.kh — بأيّ عدد جلساتٍ وفرعٍ وفترة
  //  «المسترجع للمرضى» (§4.kd) — للمسؤول ولمدير الفرع على فروعه، قراءةٌ محضة.
  registerPatientRefundsReportRoutes(app, isAuthenticated);
  registerDebtsReportRoutes(app, isAuthenticated);
  //  «ملخص مرضى اليوم» (§4.gy) — بمفتاحٍ يشعله المالكُ لكلّ موظّف.
  registerTodaySummaryRoutes(app, isAuthenticated);
  registerPatientEditRulesRoutes(app, isAuthenticated);
  //  «طلب معاينة جديدة» — الاستمارةُ ببيانات المريض ثمّ الإرسالُ للمعاينة (§4.el).
  registerNewExamRequestRoutes(app, isAuthenticated, { phoneConflictBody });

  // متابعةُ ما بعد المعاينة (ترحيل ٠٥٣): قرار المريض، وتعديل السعر
  // باعتماد الطبيب، واعتمادُ الشراء الذي ينادي «تخصيص» نفسها.
  registerFollowupRoutes(app, isAuthenticated);
  //  **المراجعةُ المالية لعملياتِ «بلا معاينة»** (ترحيل ٠٦٧): العمليةُ
  //  تمضي والمالُ ينتظر اعتمادَ طبيبٍ مخوَّل.
  registerPendingChargeRoutes(app, isAuthenticated);
  //  دفترُ القاصة اليوميّ (§4.ca).
  registerCashBookRoutes(app, isAuthenticated);
  registerQiCardRoutes(app, isAuthenticated);
  registerMoneyCorrectionRoutes(app, isAuthenticated);
  registerReserveWithdrawalRoutes(app, isAuthenticated);
  registerPatientRefundRoutes(app, isAuthenticated);
  registerHospitalRatioRoutes(app, isAuthenticated);
  registerInstallmentRoutes(app, isAuthenticated);
  //  أرقامُ الشريط الجانبيّ في طلبٍ واحد (§4.ii).
  registerSidebarBadgeRoutes(app, isAuthenticated);
  //  §4.jy — الطلباتُ الماليّة المحوَّلة إلى مدير الفرع بعد مهلة المسؤول، وإعدادُها.
  registerApprovalEscalationRoutes(app, isAuthenticated);
  registerPhysioProtocolRoutes(app, isAuthenticated);
  registerPhysioPlanRoutes(app, isAuthenticated);
  //  اعتمادُ العلامة الحمراء في معاينة العلاج الطبيعي (ترحيل ١٩٨، §4.gz).
  registerPhysioExamReviewRoutes(app, isAuthenticated);
  registerPhysioAgentRoutes(app, isAuthenticated);
  //  §4.he — مسوّدةُ معاينة العلاج الطبيعي وBionic AI داخل الاستمارة.
  registerPhysioExamDraftRoutes(app, isAuthenticated);
  //  §4.im التكملة — مرفقٌ بعد توقيع المعاينة واعتمادُه (ترحيل ٢٣٢).
  registerPhysioExamAttachmentRoutes(app, isAuthenticated);
  //  §4.hf (ترحيل ٢٠٤) — طلبُ استعمال Bionic AI من المسؤول العام.
  registerPhysioAiAccessRoutes(app, isAuthenticated);
  registerAdminReversalRoutes(app, isAuthenticated);
  registerPaymentCorrectionRoutes(app, isAuthenticated);
  //  المراجعةُ اليومية: سردٌ إشرافيٌّ للقراءة فقط فوق الجداول أعلاه —
  //  بلا كتابةٍ ولا اعتماد. راجع server/daily_review/store.ts.
  registerDailyReviewRoutes(app, isAuthenticated);
  //  معرفةُ المساعد الذكي الموثوقة (AI Assistant v2، ترحيل ٠٧٥): تقديمُ
  //  اقتراحٍ لأيّ موظّف، وإدارةُ المقالات/الاقتراحات للمسؤول العام وحده.
  //  راجع server/ai/knowledge/store.ts.
  registerAiKnowledgeRoutes(app, isAuthenticated);
  //  سجلُّ محادثات المساعد (٠٨٤) — **قراءةٌ محضة**: «محادثاتي» لكلّ
  //  موظّف، و«كلُّ المحادثات» للمسؤول العام وحده. الكتابةُ الوحيدة تقع
  //  في `/api/ai/chat` أعلاه، لا في هذه النقاط.
  registerAiConversationRoutes(app, isAuthenticated);
  //  تدريبُ الموظّفين (ترحيل ٠٧٦): كتالوجٌ وقدرات، تصحيحُ اختباراتٍ حتميّ،
  //  وعرضُ إدارة مقيَّد. راجع server/training/store.ts.
  registerTrainingRoutes(app, isAuthenticated);
  registerDiscountRoutes(app, isAuthenticated);
  registerPatientTrashRoutes(app, isAuthenticated);
  registerPatientBranchAccessRoutes(app, isAuthenticated);

  // ══ تواصلُ المريض ═══════════════════════════════════════════════════════
  //  واتساب صادرٌ فقط: الرقمُ المسجَّل هو الوجهة، والترحيبُ يُستحقّ لحظةَ الحفظ.
  //  **وتلغرام عاد قناةً ثانية** (قرارُ المالك ٢٠٢٦-١٠-٠٢، §4.bl): الاستقبالُ يُصدر رمز QR من ملفّ المريض
  //  (`/api/patients/:id/communication/*`)، والمريضُ يضغط «ابدأ» في بوت المرضى فيصل الـwebhook — بابٌ عامّ واحد
  //  يحرسه سرٌّ في الترويسة وحدها. معطَّلٌ تماماً (٥٠٣) بلا متغيّرات `PATIENT_TELEGRAM_*`.
  //
  //  (وتنبيهاتُ المالك الداخلية في `notifications/telegram.ts` شأنٌ آخر
  //   تماماً ولم تُمَسّ: بوتٌ آخر للإدارة لا للمرضى.)
  registerPatientCommunicationRoutes(app, isAuthenticated);
  registerPatientTelegramWebhook(app);
  //  تنبيهاتُ الموظّفين — بوتٌ ثالثٌ منفصل (§4.by): ربطٌ بتذكرةٍ يصدرها المسؤول، ولوحةُ «مَن يستلم ماذا» له وحده.
  registerStaffTelegramRoutes(app, isAuthenticated);
  //  ترحيل ٢١١ — الإشعاراتُ داخل التطبيق لصاحب الصندوق وحده.
  registerStaffInboxRoutes(app, isAuthenticated);
  //  ترحيل ٢١٢ — إشعاراتُ الهاتف والتطبيق مغلق (Web Push).
  registerWebPushRoutes(app, isAuthenticated);
  registerLiveIncomeRoutes(app, isAuthenticated);
  //  تحيّةُ الموظّف اليومية (§4.dp) — مرّةً كلَّ يوم، والعباراتُ للمسؤول.
  registerStaffGreetingRoutes(app, isAuthenticated);
  //  ترتيبُ الشريط الجانبيّ لكلّ حساب (§4.ed) — صاحبُه وحده يرتّب قائمتَه.
  registerSidebarOrderRoutes(app, isAuthenticated);
  //  الساعةُ والطقسُ في رأس القائمة (§4.es) — طقسُ مدينة الفرع النشط من الأرصاد النرويجية، محفوظاً في الخادم.
  registerWeatherRoutes(app, isAuthenticated);
  //  بطاقةُ المريض في تلغرام (§4.bv) — عامّةٌ بتوقيع تلغرام لا بجلسة موظّف.
  registerPatientCardRoutes(app, isAuthenticated);
  registerPatientWhatsappRoutes(app, isAuthenticated);
  //  بوابةُ المريض (ترحيل ٢٢٤) — مساراتُ المريض بملفّ `bc_portal` لا بجلسة موظّف، ومساراتُ الموظّف بالمواعيد والكود.
  registerPatientPortalRoutes(app, isAuthenticated);
  registerPatientBroadcastRoutes(app, isAuthenticated);

  return httpServer;
}
