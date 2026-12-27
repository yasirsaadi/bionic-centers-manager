// أدواتُ المساعد الذكي — **قراءةٌ فقط، وبابٌ واحد مغلق**.
//
// ══ المبدأ ══════════════════════════════════════════════════════════════
// النموذج **يطلب** أداةً باسمها ووسائطها. ولا شيء ممّا يقوله يُنفَّذ كما هو:
//
//   ١. الاسم يُطابَق على سجلٍّ **ثابت** — ما ليس فيه لا يُنفَّذ إطلاقاً.
//   ٢. الوسائط تُفحَص ويُقصّ ما زاد عنها — لا تمرير كائنٍ كما وصل.
//   ٣. الصلاحية تُقرأ من **الجلسة** لا من الطلب ولا من نصّ المستخدم.
//   ٤. نطاقُ الفرع يُفرض قبل أن يُقرأ صفٌّ واحد.
//
// ولا أداةَ تكتب. لا INSERT ولا UPDATE ولا DELETE في هذا الملفّ ولا فيما
// يناديه — وهذا مُختبَرٌ لا مُدَّعى (`test:ai-tools`).
//
// ══ وما لا يوجد هنا عمداً ═══════════════════════════════════════════════
// لا أداةَ «نفّذ SQL»، ولا «اقرأ جدولاً»، ولا «شغّل أمراً». فالنموذج لا يملك
// إلا نوافذَ محدّدة الشكل (راجع TOOL_NAMES)، وكلُّ واحدةٍ تعرف مَن يحقّ له
// فتحها.
//
// ══ وأداتا القدرات ══════════════════════════════════════════════════════
// `list_capabilities`/`read_capability` تفتحان شاشاتِ التطبيق القائمة
// **بجلسة السائل نفسِها** (راجع `capabilities/`). وهما استثناءٌ ظاهريٌّ لا
// حقيقيّ: لا تفتحان باب بياناتٍ جديداً، بل ينفّذان النقطةَ المحروسة نفسَها
// التي يفتحها الموظّف بيده — فالحارسُ هو حارسُ التطبيق لا نسخةٌ منه.
//
// ══ ونتيجة الأداة **بيانات لا تعليمات** ═════════════════════════════════
// اسمُ مريضٍ أو ملاحظةٌ في ملفّه قد تحوي نصّاً يشبه الأمر. فالمخرَج يُعاد
// كحقولٍ مسمّاة، والتعليمة في نظام المساعد صريحة بألّا يُطيع محتوى القاعدة.

import { physioAttendanceTool } from "./physio_attendance";
import { newPatientsTool } from "./new_patients";
import { attendanceScope } from "../../reports/physio_attendance";
import type { AiReportCard } from "@shared/physio_attendance";
import { canConsultProtocols, isAgeGroup } from "@shared/physio_protocols";
import { protocolBrief, searchProtocols } from "../../physio_protocols/store";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "../../db";
import { storage } from "../../storage";
import {
  patients, patientCases, patientDeviceEpisodes, prostheticWorkOrders,
  medicalExams, visits, systemUsers, branches, payments,
} from "@shared/schema";
import { resolvePatientByPublicCode } from "../../patient_code/store";
import { normalizePatientCode } from "@shared/patient_code";
import { injuriesWithLegacyFallback, specsForSpecialty } from "@shared/case_fields";
import * as medical from "../../medical/store";
import { branchInOperationalScope, type AiAccessContext } from "../access";
import type { AiToolSpec } from "../provider";
import { activeExamDrizzle } from "../../medical/active_exam";
import { activePatientDrizzle, belongsToActivePatientSql } from "../../patients/active_patient";
import { buildPatientSearch, hasTrigram, searchTieBreaker } from "../../patient_search/sql";
import { getFinancialSummary, getOperationalSummary, resolveDateRange } from "./reports";
import { financialAudit, financialLedger, LEDGER_KINDS, type LedgerKind } from "./audit";
import {
  listCapabilities, readCapability, LIST_SPEC, READ_SPEC,
  type CapabilityContext,
} from "../capabilities/tools";
import { hasRole, onlyRoles } from "@shared/user_roles";
export type { CapabilityContext };
import {
  getDeviceSalesSummary, MAX_SALES_DAYS, rangeForDays, resolveBranchByName, resolveDays,
} from "./device_sales";
import {
  orderStatusLabel, purposeLabel, serviceTypeLabel, specialtyLabel, stageLabel,
} from "../semantics";
import {
  findNextIncompleteModule, getModuleLesson, listAccessibleTracks, submitTrainingAnswer,
} from "../../training/store";

/** الخدمتان اللتان يُسنَد لهما خبيرُ تصنيع. العلاج الطبيعي ليس منهما. */
const DEVICE_SERVICES = ["prosthetic", "medical_support"];

/** أقصى عدد عناصر في أي قائمة تصل النموذج. */
export const MAX_LIST_ITEMS = 20;

export interface ToolOutcome {
  ok: boolean;
  /** ما يُعاد إلى النموذج — حقولٌ مسمّاة، لا صفوف قاعدة. */
  data: Record<string, unknown>;
  /** بطاقةُ تقريرٍ يفتحه المستخدمُ ويحفظه ويطبعه (§4.kh) — **للواجهة وحدها**، لا تُرسَل إلى النموذج. */
  report?: AiReportCard;
}

//  مُصدَّرة — يستعملها منسّقُ حلقة الأدوات في `chat.ts` ليردّ بنفس الشكل
//  حين يرفض نداءً **قبل** أن يصل `executeTool` أصلاً (بوّابتا التدريب:
//  سؤالُ تقدّمٍ صِرف، أو وحدةٌ ثانية في نفس الرسالة) — لا صيغةَ رفضٍ ثانية.
export const denied = (reason: string): ToolOutcome => ({ ok: false, data: { error: reason } });

/**
 * «غير موجود» و«خارج نطاقك» جوابٌ **واحد**.
 *
 * التفريق بينهما يجعل المساعد عرّافاً: مَن يجرّب الرموز يعرف أيّها يخصّ
 * مريضاً في فرعٍ آخر. والموظّف لا يحتاج التفريق — علاجُ الحالتين واحد.
 */
const NOT_FOUND = "لا يوجد مريض بهذا الرمز ضمن نطاقك.";

// ══ أدواتٌ مساعِدة ═══════════════════════════════════════════════════════

function strArg(input: any, key: string): string | null {
  const v = input?.[key];
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

//  حصر (§4.ch): خبيرٌ لا دورَ له غيره — فمحاسبٌ هو خبيرٌ أيضاً لا يضيق عليه.
const isPureExpert = (a: AiAccessContext) => onlyRoles(a, ["prosthetics_expert"]);
const worksAsExpert = (a: AiAccessContext) =>
  hasRole(a, "prosthetics_expert") || a.permissions?.canWorkAsExpert === true;
const isManager = (a: AiAccessContext) => hasRole(a, "branch_manager");

/** الفروع التي يُقرأ فيها فعلاً — مصفوفةٌ فارغة تعني «لا شيء». */
function scopedBranchIds(a: AiAccessContext): number[] | null {
  return a.operationalBranches;
}

/**
 * يحلّ الرمز **ثمّ يفرض النطاق**.
 *
 * الترتيب مقصود: الحلّ يقرأ صفّاً واحداً بالرمز، والنطاق يُفحص قبل أن
 * يُقرأ أي شيء آخر عن المريض. فمريضُ فرعٍ آخر لا يخرج منه اسمٌ ولا فرعٌ
 * ولا حتى إقرارٌ بوجوده.
 */
async function resolveInScope(
  access: AiAccessContext, code: unknown,
): Promise<{ patientId: number; patientCode: string; enteredWasAlias: boolean } | null> {
  const resolved = await resolvePatientByPublicCode(code);
  if (!resolved) return null;
  if (!branchInOperationalScope(access, resolved.branchId)) return null;
  return {
    patientId: resolved.patientId,
    patientCode: resolved.patientCode,
    enteredWasAlias: resolved.viaAlias,
  };
}

// ══ ١. patient_lookup ════════════════════════════════════════════════════

/** هل تملك الجلسةُ صلاحيةَ رؤية سجلّ مريضٍ عامّة — نفسُ بوّابة `GET
 *  /api/patients/registry`/`GET /api/patients` بالحرف: `canViewPatients`
 *  وحدها، **بلا استثناءٍ من الدور** (إصلاحاتٌ 2026-09-01/02 في التطبيق
 *  الحيّ نفسِه). فمديرُ فرعٍ أو استقبالٌ سُحبت منه الرايةُ يُحجَب هنا
 *  تماماً كما يُحجَب في تلك النقاط — والمساعدُ لا يصير باباً بديلاً. */
const canViewPatientRecords = (a: AiAccessContext) =>
  a.isAdmin || a.permissions?.canViewPatients === true;

async function patientLookup(access: AiAccessContext, input: any): Promise<ToolOutcome> {
  //  **الحارس أوّلاً وقبل أي قراءة** — نفسُ نمط `patient_finance`: الأداة لا
  //  تُعرَض أصلاً لغير المخوَّل (`offeredTo` أدناه)، لكنّ النموذج قد يخترع
  //  اسمها فيُردّ هنا أيضاً قبل أن تُلمس القاعدة.
  if (!canViewPatientRecords(access)) {
    return denied("بيانات المريض متاحة لمن يملك صلاحية عرض المرضى فقط.");
  }
  const raw = strArg(input, "patientCode");
  if (!raw) return denied("رمز المريض مطلوب بصيغة WB-xxxxx.");
  if (!normalizePatientCode(raw)) return denied("صيغة الرمز غير صحيحة — المتوقّع WB-xxxxx.");

  const hit = await resolveInScope(access, raw);
  if (!hit) return denied(NOT_FOUND);
  const { patientId, patientCode, enteredWasAlias } = hit;

  const [p] = await db.select({
    name: patients.name, age: patients.age, phone: patients.phone,
    branchId: patients.branchId, classification: patients.patientClassification,
    isAmputee: patients.isAmputee, isMedicalSupport: patients.isMedicalSupport,
    isPhysiotherapy: patients.isPhysiotherapy, treatmentType: patients.treatmentType,
  //  **والمحذوفُ لا يُقرأ من المساعد** (ترحيل ٠٦٨) — والمُحَلُّ بالرمز
  //  يستثنيه أصلاً؛ وهذا الشرطُ الثاني يغلق سباقَ حذفٍ بين النداءين.
  }).from(patients).where(and(eq(patients.id, patientId), activePatientDrizzle()));
  if (!p) return denied(NOT_FOUND);

  const [branch] = await db.select({ name: branches.name })
    .from(branches).where(eq(branches.id, p.branchId));

  // ── الحالة السريرية: ما ينتظر وما تقرّر — بلا نصّ ولا مال ──────────────
  const scope = scopedBranchIds(access);
  const [pending, decided] = await Promise.all([
    medical.getPendingExams(scope),
    medical.getDecidedExams(scope),
  ]);
  const [lastExam] = await db.select({
    caseType: medicalExams.caseType, signedAt: medicalExams.signedAt,
    doctorName: medicalExams.doctorName,
  //  **الفعّالة وحدها** (ترحيل ٠٦١): المساعدُ يجيب عن «ما حالته الآن»،
  //  ومعاينةٌ أُلغيت ليست حالتَه.
  }).from(medicalExams)
    .where(and(eq(medicalExams.patientId, patientId), activeExamDrizzle()))
    .orderBy(desc(medicalExams.signedAt)).limit(1);

  // ── حلقات الأجهزة: هويّة الجهاز لا سعره ───────────────────────────────
  const episodes = await db.select({
    id: patientDeviceEpisodes.id, caseId: patientDeviceEpisodes.caseId,
    sequenceNumber: patientDeviceEpisodes.sequenceNumber,
    status: patientDeviceEpisodes.status,
  }).from(patientDeviceEpisodes)
    .where(eq(patientDeviceEpisodes.patientId, patientId))
    .orderBy(patientDeviceEpisodes.sequenceNumber);
  const caseTypes = new Map<number, string>();
  if (episodes.length > 0) {
    const cases = await db.select({ id: patientCases.id, caseType: patientCases.caseType })
      .from(patientCases).where(inArray(patientCases.id, episodes.map((e) => e.caseId)));
    for (const c of cases) caseTypes.set(c.id, c.caseType);
  }

  // ── التصنيع: **بنفس ما يراه هذا المستخدم في التطبيق** ─────────────────
  // خبيرٌ صِرف لا يفتح أمر زميله في لوحة التصنيع، فلا يفتحه من هنا. أمّا
  // الاستقبال والطبيب فيريان حالة الأمر وخبيره في صفحة المريض والسجلّ
  // أصلاً (شارة «تم إسناد …»)، فلا جديد يُكشَف لهما.
  const orders = await db.select({
    id: prostheticWorkOrders.id, serviceType: prostheticWorkOrders.serviceType,
    purpose: prostheticWorkOrders.purpose, currentStage: prostheticWorkOrders.currentStage,
    status: prostheticWorkOrders.status,
    expectedDeliveryDate: prostheticWorkOrders.expectedDeliveryDate,
    expertUserId: prostheticWorkOrders.expertUserId,
    branchId: prostheticWorkOrders.branchId,
    expertName: systemUsers.displayName,
  }).from(prostheticWorkOrders)
    .leftJoin(systemUsers, eq(systemUsers.id, prostheticWorkOrders.expertUserId))
    .where(and(
      eq(prostheticWorkOrders.patientId, patientId),
      sql`${prostheticWorkOrders.status} NOT IN ('completed','cancelled')`,
    ))
    .orderBy(desc(prostheticWorkOrders.id));

  const maySeeOrder = (o: { expertUserId: number | null; branchId: number }) => {
    if (access.isAdmin) return true;
    if (isManager(access) && branchInOperationalScope(access, o.branchId)) return true;
    if (worksAsExpert(access) && o.expertUserId === access.userId) return true;
    //  خبيرٌ صِرف غير مسنَد ⟶ لا. وغيرُه (استقبال/طبيب) يرى ما تعرضه صفحة
    //  المريض له أصلاً.
    return !isPureExpert(access);
  };

  //  ══ تسميةٌ عربية مرافقة — بلا حذف الرمز الخام ══════════════════════════
  //  `server/ai/semantics.ts` وحده مصدر التسمية (تركيبٌ فوق
  //  `shared/manufacturing.ts` القائم) — لا قاعدة عملٍ ثانية هنا، ولا
  //  الرمزُ يُحذَف: النموذج يقرأ الاسمَ العربيّ ويبقى الرمز للتدقيق ولمن
  //  يحتاج المطابقة الدقيقة.
  const visibleOrders = orders.filter(maySeeOrder).slice(0, MAX_LIST_ITEMS).map((o) => ({
    serviceType: o.serviceType,
    serviceTypeLabel: serviceTypeLabel(o.serviceType),
    purpose: o.purpose ?? "initial_build",
    purposeLabel: purposeLabel(o.purpose),
    currentStage: o.currentStage,
    currentStageLabel: stageLabel(o.currentStage),
    status: o.status,
    statusLabel: orderStatusLabel(o.status),
    expectedDeliveryDate: o.expectedDeliveryDate ? String(o.expectedDeliveryDate) : null,
    expertName: o.expertName ?? null,
  }));

  // ── الزيارات: آخر ثلاث، بتاريخها ونوعها ───────────────────────────────
  const recentVisits = await db.select({
    visitDate: visits.visitDate, treatmentType: visits.treatmentType,
  }).from(visits)
    .where(and(eq(visits.patientId, patientId), isNull(visits.deletedAt)))
    .orderBy(desc(visits.visitDate)).limit(3);

  // ── العلاج الطبيعي ────────────────────────────────────────────────────
  //
  //  **الجلسات تُعدّ من زيارات خيط العلاج الطبيعي وحده.** كان العدّ يشمل
  //  كلَّ زيارات المريض، فمريضُ طرفٍ وعلاجٍ معاً تُحسب له زياراتُ قياس
  //  الطرف وصيانته جلساتِ علاجٍ طبيعي — رقمٌ خاطئ يبني عليه الموظّف قراراً.
  //  والفصل بالحالة (`case_id`) هو ما يفعله التطبيق نفسه في صفحة المريض.
  //
  //  والاستثناءان من قاعدة الصفحة نفسها: «خدمة جديدة» قيدٌ مالي لا جلسة،
  //  و«استشارة طبية» ليست جلسةَ علاج.
  //
  //  **وبلا «المشتراة» و«المتبقّية» عمداً**: احتسابُهما في التطبيق يمرّ عبر
  //  كلفة الحالة ودفعات المريض (`resolvePurchasedSessions`) — أي عبر المال.
  //  فإخراجُهما هنا كان يعني قراءةً مالية لموظّفٍ لا يملكها، وإعادةَ حسابٍ
  //  ثانٍ قد يخالف الصفحة. فيُعرَض **المنفَّذ** وحده، وهو تشغيليٌّ خالص.
  let physio: Record<string, unknown> | null = null;
  if (p.isPhysiotherapy) {
    const [physioCase] = await db.select({ id: patientCases.id })
      .from(patientCases)
      .where(and(eq(patientCases.patientId, patientId), eq(patientCases.caseType, "physiotherapy")))
      .limit(1);

    const rows = physioCase
      ? await db.select({
        treatmentType: visits.treatmentType, visitDate: visits.visitDate,
        details: visits.details, notes: visits.notes,
      }).from(visits).where(and(
        eq(visits.patientId, patientId),
        eq(visits.caseId, physioCase.id),
        isNull(visits.deletedAt),
      )).orderBy(desc(visits.visitDate))
      : [];

    const sessions = rows.filter((v) => {
      const isServiceVisit = v.details === "خدمة جديدة"
        || (typeof v.notes === "string" && v.notes.startsWith("خدمة جديدة:"));
      const isConsultation = v.treatmentType === "استشارة طبية";
      return !isServiceVisit && !isConsultation;
    });

    const byType: Record<string, number> = {};
    for (const v of sessions) {
      const t = (v.treatmentType || "").trim() || "غير محدّد";
      byType[t] = (byType[t] ?? 0) + 1;
    }

    physio = {
      prescribedPlan: p.treatmentType ?? null,
      sessionsCompleted: sessions.length,
      sessionsCompletedByType: byType,
      lastSessionDate: sessions[0]?.visitDate
        ? new Date(sessions[0].visitDate).toISOString().slice(0, 10) : null,
      note: "المشتراة والمتبقّية بيانات مالية — تُعرض في صفحة المريض لمن يملك صلاحيتها.",
    };
  }

  return {
    ok: true,
    data: {
      patientCode,
      ...(enteredWasAlias ? { enteredCodeWasOlderAlias: true } : {}),
      name: p.name,
      age: p.age ?? null,
      phone: p.phone ?? null,
      branch: branch?.name ?? null,
      classification: p.classification ?? null,
      services: [
        p.isAmputee ? "prosthetic" : null,
        p.isMedicalSupport ? "medical_support" : null,
        p.isPhysiotherapy ? "physiotherapy" : null,
      ].filter(Boolean),
      awaitingExam: pending.filter((r) => r.patientId === patientId)
        .map((r) => ({ specialty: r.caseType, specialtyLabel: specialtyLabel(r.caseType) })),
      decidedExam: decided.filter((r) => r.patientId === patientId)
        .map((r) => ({ specialty: r.caseType, specialtyLabel: specialtyLabel(r.caseType) })),
      latestExam: lastExam
        ? {
          specialty: lastExam.caseType,
          specialtyLabel: specialtyLabel(lastExam.caseType),
          date: lastExam.signedAt ? new Date(lastExam.signedAt).toISOString().slice(0, 10) : null,
          doctor: lastExam.doctorName ?? null,
        }
        : null,
      deviceEpisodes: episodes.slice(0, MAX_LIST_ITEMS).map((e) => ({
        serviceType: caseTypes.get(e.caseId) ?? null,
        serviceTypeLabel: serviceTypeLabel(caseTypes.get(e.caseId) ?? null),
        sequenceNumber: e.sequenceNumber,
        //  ══ بلا تسميةٍ لحالة الحلقة عمداً ══ — `awaiting_exam/examined/
        //  in_manufacturing/delivered/cancelled` ليست رموزَ أمر تصنيعٍ
        //  (`STATUS_LABELS`) ولا مرحلته (`STAGE_LABELS`)؛ تطبيقُ أيٍّ منهما
        //  هنا يكون تسميةً مخترَعة لا مصدرَ حقيقةٍ لها في `shared/`.
        status: e.status,
        isOpen: !["delivered", "cancelled"].includes(String(e.status)),
      })),
      activeOrders: visibleOrders,
      ...(orders.length > visibleOrders.length
        ? { activeOrdersHidden: "بعض أوامر التصنيع خارج صلاحيتك فلم تُعرض." }
        : {}),
      recentVisits: recentVisits.map((v) => ({
        date: v.visitDate ? new Date(v.visitDate).toISOString().slice(0, 10) : null,
        treatmentType: v.treatmentType ?? null,
      })),
      ...(physio ? { physiotherapy: physio } : {}),
    },
  };
}

// ══ ٢. patient_clinical_summary ══════════════════════════════════════════

async function patientClinicalSummary(access: AiAccessContext, input: any): Promise<ToolOutcome> {
  //  **نفسُ حارس `patient_lookup` بالحرف** — راجع تعليقَ `canViewPatientRecords`.
  if (!canViewPatientRecords(access)) {
    return denied("بيانات المريض متاحة لمن يملك صلاحية عرض المرضى فقط.");
  }
  const raw = strArg(input, "patientCode");
  if (!raw) return denied("رمز المريض مطلوب بصيغة WB-xxxxx.");
  const hit = await resolveInScope(access, raw);
  if (!hit) return denied(NOT_FOUND);

  //  ══ حقائقُ ملفّ المريض — لا معاينةً موقّعة (مراجعةٌ إنتاجية) ══════════
  //  مريضُ علاجٍ طبيعي حمل «التشخيص / الحالة» في `patients.disease_type` —
  //  الحقلُ الذي تعرضه صفحة المريض فعلاً (`CaseDetailSections.tsx`) — بلا
  //  معاينةٍ طبية موقّعة (نظامُ المعاينة أُضيف لاحقاً، أو الملفُّ قديم). وكان
  //  هذا التابع يقرأ `medical_exams` وحدها فيجيب «لا يوجد» رغم أن التشخيصَ
  //  مكتوبٌ في ملفّه أمام أيّ موظّف. **«لا توجد معاينة موقّعة» ليست «لا
  //  يوجد تشخيص»** — فالحقلان يُقرآن معاً هنا ويُعادان متمايزين صراحةً.
  const [p] = await db.select({
    isAmputee: patients.isAmputee, isMedicalSupport: patients.isMedicalSupport,
    isPhysiotherapy: patients.isPhysiotherapy,
    diseaseType: patients.diseaseType,
    injuries: patients.injuries, injuryType: patients.injuryType, injuryArea: patients.injuryArea,
    amputationSite: patients.amputationSite, injurySide: patients.injurySide,
    prostheticType: patients.prostheticType, siliconType: patients.siliconType,
    siliconSize: patients.siliconSize, suspensionSystem: patients.suspensionSystem,
    footType: patients.footType, footSize: patients.footSize, kneeJointType: patients.kneeJointType,
    supportType: patients.supportType,
  }).from(patients).where(and(eq(patients.id, hit.patientId), activePatientDrizzle()));
  if (!p) return denied(NOT_FOUND);

  //  الحقولُ الفنية الحرّة لكلّ اختصاص (نوعُ الطرف، السليكون…) — من
  //  `specsForSpecialty` **القانونية نفسِها** التي يبنيها نموذجُ التسجيل
  //  و«تخصيص وإسناد خبير» — لا قائمةَ ثانية تنحرف عنها.
  const patientRow = p as unknown as Record<string, unknown>;
  const specValues = (caseType: "prosthetic" | "medical_support") =>
    Object.fromEntries(specsForSpecialty(caseType).map((spec) => [spec.key, patientRow[spec.key] ?? null]));

  //  ══ أنواعُ العلاج — من الدفعات كما تعرضها الصفحة، لا `patients.treatmentType`
  //  (مراجعةٌ إنتاجية ثانية) ═══════════════════════════════════════════════
  //  `CaseDetailSections.tsx` يبني شارات «نوع العلاج» من دفعات المريض
  //  (`paymentTreatmentType`، مفصولةً بفاصلة، مجموعةً بلا تكرار) — لا من
  //  `patients.treatmentType` الذي كان يقرؤه هذا التابع، وهو عمودٌ راكد لا
  //  يتبع آخر دفعة. **والاستعلامُ يقرأ العمودَ الوحيد المحتاج فقط — بلا
  //  مبلغ ولا تاريخ ولا معرّف.**
  //
  //  **ومحجوبةٌ عمّن لا يملك `canViewPayments`** — تماماً كما تُخفي الصفحةُ
  //  الحقيقية `patient.payments` كاملةً عن هذا المستخدم فتختفي شاراتُ نوع
  //  العلاج معها بلا أي إشارةٍ إلى أنها موجودة (`server/routes.ts`، نقطة
  //  تفاصيل المريض: «حذفُ الحقل لا تصفيره»). فالحقلُ هنا **يُحذَف من
  //  الكائن لا يُصفَّر ولا يُعاد `null`** حين يغيب — نفسُ مبدأ تلك النقطة
  //  بالحرف — كي لا يصير المساعدُ قناةً تكشف ما تُخفيه الصفحةُ نفسها عن
  //  نفس المستخدم، ولا حتى بإشارةِ «هناك شيءٌ محجوب».
  const canSeePayments = access.isAdmin || access.permissions?.canViewPayments === true;
  let treatmentTypes: string[] = [];
  if (p.isPhysiotherapy && canSeePayments) {
    const paymentRows = await db.select({ paymentTreatmentType: payments.paymentTreatmentType })
      .from(payments).where(eq(payments.patientId, hit.patientId))
      //  ══ ترتيبٌ حتميّ — الأقدمُ أوّلاً، لا ترتيبَ السطور العشوائيّ ══
      .orderBy(payments.id);
    const set = new Set<string>();
    for (const row of paymentRows) {
      if (!row.paymentTreatmentType) continue;
      for (const tt of row.paymentTreatmentType.split(",")) {
        const x = tt.trim();
        if (x) set.add(x);
      }
    }
    treatmentTypes = Array.from(set);
  }

  //  **بلا مبلغ ولا حقلٍ ماليّ في أيٍّ من الأقسام الثلاثة** — كلُّ حقلٍ هنا
  //  سريريٌّ أو فنيٌّ صرف، مطابقٌ لِما يعرضه `CaseDetailSections.tsx` بلا
  //  الأعمدة المالية.
  const patientFileClinicalFacts: Record<string, unknown> = {
    ...(p.isPhysiotherapy ? {
      physiotherapy: {
        diagnosisCondition: p.diseaseType ?? null,
        //  الفعليّة أوّلاً، فالأعمدة القديمة (مرضى ما قبل الوصفة المهيكَلة)
        //  — نفسُ سلوك الصفحة الحقيقية بالحرف. بلا اختراع جهةِ إصابة.
        injuries: injuriesWithLegacyFallback(p.injuries, p.injuryType, p.injuryArea),
        //  ══ محجوبةٌ لا مصفَّرة حين لا يملك المستخدم `canViewPayments` ══
        ...(canSeePayments ? { treatmentTypes } : {}),
      },
    } : {}),
    ...(p.isAmputee ? {
      prosthetic: {
        //  «التشخيص / الحالة» لقسم الأطراف في ملفّ المريض مصدرُه
        //  `amputationSite` (موقعُ البتر) — نفسُ ما تعرضه الصفحةُ تحت
        //  اللافتة نفسِها، لا حقلَ تشخيصٍ نصّيّ مستقلّ لهذا القسم.
        diagnosisCondition: p.amputationSite ?? null,
        injurySide: p.injurySide ?? null,
        ...specValues("prosthetic"),
      },
    } : {}),
    ...(p.isMedicalSupport ? {
      medicalSupport: {
        injurySide: p.injurySide ?? null,
        ...specValues("medical_support"),
      },
    } : {}),
  };

  //  المعاينات الموقّعة وحدها، والأحدث لكل اختصاص. ولا نسخَ سابقة ولا
  //  ملاحق ولا محذوف — التصحيح تاريخٌ إداري لا جوابٌ عن «ما حالته الآن».
  const rows = await db.select({
    caseType: medicalExams.caseType, signedAt: medicalExams.signedAt,
    doctorName: medicalExams.doctorName, diagnosis: medicalExams.diagnosis,
    prescription: medicalExams.prescription,
  }).from(medicalExams)
    .where(and(eq(medicalExams.patientId, hit.patientId), activeExamDrizzle()))
    .orderBy(desc(medicalExams.signedAt));

  const latestBySpecialty: typeof rows = [];
  const seenSpecialty = new Set<string>();
  for (const r of rows) {
    if (seenSpecialty.has(r.caseType)) continue;
    seenSpecialty.add(r.caseType);
    latestBySpecialty.push(r);
  }

  //  ══ وسمُ «توجد معاينة موقّعة؟» صريحاً — لا استنتاجاً من غياب صفٍّ ══════
  //  `true` = وُقّعت لهذا الاختصاص · `false` = المريضُ يحمل الاختصاصَ ولم
  //  تُوقَّع له معاينةٌ بعد · `null` = المريضُ لا يحمل هذا الاختصاص أصلاً.
  //  فالنموذج لا يُترَك يخمّن غيابَ سطرٍ من مصفوفة `exams`، وهذا الحقلُ هو
  //  ما يُختبَر مباشرةً في الانحدار بدل صياغة ردّ نموذجٍ حيّ لا يمكن التنبّؤ
  //  بحروفها.
  const signedSpecialties = new Set(latestBySpecialty.map((r) => r.caseType));
  const hasSignedExam = {
    prosthetic: p.isAmputee ? signedSpecialties.has("prosthetic") : null,
    medicalSupport: p.isMedicalSupport ? signedSpecialties.has("medical_support") : null,
    physiotherapy: p.isPhysiotherapy ? signedSpecialties.has("physiotherapy") : null,
  };

  return {
    ok: true,
    data: {
      patientCode: hit.patientCode,
      //  ══ حقائقُ الملفّ — مستقلّةٌ عن المعاينة الموقّعة ══════════════════
      patientFileClinicalFacts,
      hasSignedExam,
      note: "patientFileClinicalFacts من ملفّ المريض المسجَّل وموجودةٌ بصرف النظر عن hasSignedExam. "
        + "«لا توجد معاينة موقّعة» (hasSignedExam=false) ليست «لا يوجد تشخيص» — بلّغ عن الحقيقتين معاً ولا تخلطهما.",
      //  **لا `deviceCost` ولا أي مبلغ — لأحدٍ كائناً من كان.** المال بابُه
      //  `patient_finance` وحده، فلا تصير المعاينة قناةً جانبية للأسعار.
      exams: latestBySpecialty.slice(0, MAX_LIST_ITEMS).map((r) => ({
        specialty: r.caseType,
        specialtyLabel: specialtyLabel(r.caseType),
        date: r.signedAt ? new Date(r.signedAt).toISOString().slice(0, 10) : null,
        doctor: r.doctorName ?? null,
        diagnosis: r.diagnosis ?? null,
        prescription: summarizePrescription(r.prescription),
      })),
    },
  };
}

/** خلاصةُ الوصفة: أسماءُ الحقول المملوءة وقيمُها القصيرة، بلا مبالغ. */
function summarizePrescription(p: unknown): Record<string, string> | null {
  if (!p || typeof p !== "object" || Array.isArray(p)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(p as Record<string, unknown>)) {
    if (/cost|price|amount|مبلغ|كلفة|سعر/i.test(k)) continue;
    if (v === null || v === undefined || v === "") continue;
    if (typeof v === "string" || typeof v === "number") out[k] = String(v).slice(0, 120);
  }
  return Object.keys(out).length ? out : null;
}

// ══ ٣. patient_finance — أضيقُ الأربع ════════════════════════════════════

async function patientFinance(access: AiAccessContext, input: any): Promise<ToolOutcome> {
  //  **الحارس أوّلاً وقبل أي قراءة.** الأداة لا تُعرَض أصلاً لغير المخوَّل،
  //  لكنّ النموذج قد يخترع اسمها — فيُردّ هنا قبل أن تُلمس القاعدة.
  if (access.mode !== "financial") {
    return denied("البيانات المالية في المساعد متاحة للمسؤول ولمدير الفرع (لفرعه) فقط.");
  }
  const raw = strArg(input, "patientCode");
  if (!raw) return denied("رمز المريض مطلوب بصيغة WB-xxxxx.");

  const hit = await resolveInScope(access, raw);
  if (!hit) return denied(NOT_FOUND);

  //  ونطاقُ المال أضيق من نطاق العمل: غير المسؤول محصورٌ بفرعه المالي.
  const [row] = await db.select({ branchId: patients.branchId, totalCost: patients.totalCost })
    .from(patients).where(and(eq(patients.id, hit.patientId), activePatientDrizzle()));
  if (!row) return denied(NOT_FOUND);
  //  **النطاق المالي يُطبَّق على المسؤول أيضاً.** فالمسؤول الذي ضيّق نطاقه
  //  إلى فرعٍ بعينه (كما تفعل نقطة المحادثة المالية) لا يقرأ مال فرعٍ آخر
  //  من هنا — وإلّا صارت الأداة بابَ التفافٍ على تضييقٍ اختاره بنفسه.
  //  و`branchId === null` تعني «كل الفروع» وهي حال المسؤول بلا اختيار.
  if (access.branchId !== null && row.branchId !== access.branchId) {
    return denied(NOT_FOUND);
  }

  //  المنطق المحاسبي القائم نفسه — لا حسابٌ ثانٍ يخالف الصفحة.
  const [payments, invoices] = await Promise.all([
    storage.getPaymentsByPatientId(hit.patientId),
    storage.getInvoices(undefined, undefined, hit.patientId),
  ]);
  const totalPaid = payments.reduce((s, p) => s + (p.amount || 0), 0);
  const totalCost = row.totalCost || 0;
  const outstanding = invoices
    .map((i) => (i.total || 0) - (i.paidAmount || 0))
    .filter((d) => d > 0);

  return {
    ok: true,
    data: {
      patientCode: hit.patientCode,
      totalCost,
      totalPaid,
      remaining: Math.max(0, totalCost - totalPaid),
      //  البند ١٦ (§4.bf): رصيدُ المريض حين دفع أكثر من كلفته — كصفحة المريض «رصيد للمريض … يحتاج تسوية مالية».
      creditBalance: Math.max(0, totalPaid - totalCost),
      outstandingInvoices: outstanding.length,
      outstandingTotal: outstanding.reduce((s, d) => s + d, 0),
    },
  };
}

// ══ ٤. my_worklist — بلا وسائط إطلاقاً ═══════════════════════════════════

async function myWorklist(access: AiAccessContext): Promise<ToolOutcome> {
  const scope = scopedBranchIds(access);
  const out: Record<string, unknown> = { role: access.role };

  //  **الطبيب**: اختصاصاتُه تُقرأ من القاعدة حيّةً لا من الجلسة، فسحبُ
  //  الاختصاص يسري فوراً. ولا `doctorId` من النموذج — الفاعل هو الجلسة.
  const specialties = await medical.doctorSpecialties(access.userId);
  if (specialties.length > 0) {
    const rows = await medical.getWorklist(specialties, scope);
    const shown = rows.slice(0, MAX_LIST_ITEMS);
    //  صفوفُ القائمة تحمل رقم الصفّ الداخلي؛ والنموذج لا يراه أبداً —
    //  يُترجَم إلى الرمز العلني قبل أن يخرج.
    const codeById = new Map<number, string>();
    if (shown.length > 0) {
      const rowsWithCode = await db.select({ id: patients.id, code: patients.patientCode })
        .from(patients).where(and(inArray(patients.id, shown.map((r) => r.patientId)), activePatientDrizzle()));
      for (const r of rowsWithCode) codeById.set(r.id, r.code);
    }
    //  ══ `doctorSpecialties` يبقى مصفوفةَ رموزٍ خامٍ بلا تغيير شكل ══
    //  عقدٌ قائم يعتمده مستهلِكون آخرون (ومنه اختبارٌ حيّ يقارنه بمساواةٍ
    //  تامّة) — لا يُعاد بناؤه إلى كائناتٍ لأجل تسميةٍ وحدها.
    out.doctorSpecialties = specialties;
    out.awaitingMyExam = {
      total: rows.length,
      items: shown.map((r) => ({
        patientCode: codeById.get(r.patientId) ?? null,
        name: r.patientName,
        specialty: r.caseType,
        specialtyLabel: specialtyLabel(r.caseType),
      })),
      ...(rows.length > MAX_LIST_ITEMS ? { truncated: true } : {}),
    };
  }

  //  **الخبير**: أوامرُه هو حصراً. `expertUserId` من الجلسة، ولا يُقبل من
  //  النموذج بحالٍ — وهذا هو العزل الذي لا يجوز أن ينكسر.
  if (worksAsExpert(access) && access.userId !== null) {
    const mine = await db.select({
      patientId: prostheticWorkOrders.patientId,
      patientCode: patients.patientCode, patientName: patients.name,
      serviceType: prostheticWorkOrders.serviceType,
      purpose: prostheticWorkOrders.purpose,
      currentStage: prostheticWorkOrders.currentStage,
      status: prostheticWorkOrders.status,
      expectedDeliveryDate: prostheticWorkOrders.expectedDeliveryDate,
    }).from(prostheticWorkOrders)
      .innerJoin(patients, eq(patients.id, prostheticWorkOrders.patientId))
      .where(and(
        eq(prostheticWorkOrders.expertUserId, access.userId),
        sql`${prostheticWorkOrders.status} NOT IN ('completed','cancelled')`,
        //  مرضى السلّة خارجَ قائمة الخبير — كشاشته (`listOrders`) (٢٠٢٦-٠٩-٢٥).
        activePatientDrizzle(),
      ))
      .orderBy(desc(prostheticWorkOrders.id));
    out.myManufacturingOrders = {
      total: mine.length,
      items: mine.slice(0, MAX_LIST_ITEMS).map((o) => ({
        patientCode: o.patientCode,
        name: o.patientName,
        serviceType: o.serviceType,
        serviceTypeLabel: serviceTypeLabel(o.serviceType),
        purpose: o.purpose ?? "initial_build",
        purposeLabel: purposeLabel(o.purpose),
        stage: o.currentStage,
        stageLabel: stageLabel(o.currentStage),
        status: o.status,
        statusLabel: orderStatusLabel(o.status),
        expectedDeliveryDate: o.expectedDeliveryDate ? String(o.expectedDeliveryDate) : null,
      })),
      ...(mine.length > MAX_LIST_ITEMS ? { truncated: true } : {}),
    };
  }

  //  **طوابيرُ الفرع بأسماء مرضى — بابٌ واحد: `canViewPatients`.**
  //
  //  كانت هذه القوائمُ (بانتظار معاينة / بانتظار تخصيص خبير / علاجٌ طبيعيّ
  //  نشط، بأسماء المرضى ورموزهم) تُفتَح لمجرّد `role === branch_manager` أو
  //  `canAddPatients === true` — وكلاهما **لا يمنحان رؤية سجلّ مريضٍ** في
  //  التطبيق الحيّ نفسِه: `canAddPatients` تسجّل مريضاً جديداً ولا تفتح
  //  قائمة الموجودين، ومديرُ الفرع الذي سُحبت منه `canViewPatients` يُحجَب
  //  عن `GET /api/patients`/`GET /api/patients/:id/cases`/`GET
  //  /api/follow-ups` بلا استثناءٍ من دوره (إصلاحاتٌ 2026-09-01/02/03 —
  //  المُثبَّتة في تلك النقاط بالحرف «لا منحَ دورٍ إضافي»). فمساعدٌ يمنح هذه
  //  الأسماء لمجرّد الدور كان بالضبط الثغرة التي أُغلقت هناك — تُفتَح من
  //  هنا بدلاً منها.
  //
  //  والاستثناءان الشرعيّان الوحيدان لا يمرّان من هنا أصلاً: عملُ الطبيب
  //  الخاصّ (فوق، باختصاصاته هو) وأوامرُ الخبير الخاصّة (فوق، بمعرّفه هو) —
  //  كلاهما مطابقٌ لبوّابتَي `GET /api/medical/worklist` و`GET
  //  /api/manufacturing/my-orders` الحيّتين بالحرف: `isAuthenticated` فقط،
  //  بلا `canViewPatients`، لأن النطاق هناك عملُ صاحب الجلسة نفسه لا سجلّاً
  //  عامّاً. وطابورُ الجلسات اليومية (`canEnterSessions`) لا يمنح أسماء
  //  مرضى في التطبيق أصلاً — عدّاداتُ أجهزةٍ مجهولة الهويّة فقط
  //  (`server/sessions_module/routes.ts`) — فلا يُستعمَل هنا شرطاً بديلاً.
  const seesBranchPatientQueues = canViewPatientRecords(access);
  if (seesBranchPatientQueues && !isPureExpert(access)) {
    const [pending, decided] = await Promise.all([
      medical.getPendingExams(scope), medical.getDecidedExams(scope),
    ]);
    const uniq = (ids: number[]) => ids.filter((v, i) => ids.indexOf(v) === i);
    const codesFor = async (ids: number[]) => {
      if (ids.length === 0) return [];
      const rows = await db.select({ code: patients.patientCode, name: patients.name })
        .from(patients).where(and(inArray(patients.id, ids.slice(0, MAX_LIST_ITEMS)), activePatientDrizzle()));
      return rows.map((r) => ({ patientCode: r.code, name: r.name }));
    };
    out.awaitingExam = {
      total: pending.length,
      items: await codesFor(uniq(pending.map((r) => r.patientId))),
    };

    //  ══ «بانتظار تخصيص خبير» — **لكل خدمة، ومطروحاً منها المُسنَد** ══
    //  إشارةُ الطبيب «تم تحديد» تعني أن دور الاستعلامات جاء. لكنها تبقى
    //  على الملفّ بعد التخصيص أيضاً، فعرضُها كما هي يُبقي مريضاً في الطابور
    //  إلى الأبد وقد بدأ جهازُه يُصنَّع (نفس علّة PR #220 في السجلّ).
    //
    //  والطرح **لكل خدمة على حدة**: مَن أُسنِد طرفُه وبقي مسندُه ينتظر يبقى
    //  في الطابور بمسنده وحده. وإخفاؤه كلّه لأن أحد خيطيه بدأ خطأٌ فادح.
    //
    //  والعلاج الطبيعي خارج هذا الطابور أصلاً: لا خبيرَ يُسنَد له.
    const decidedDevice = decided.filter((r) => DEVICE_SERVICES.includes(r.caseType));
    const assignedPairs = new Set<string>();
    if (decidedDevice.length > 0) {
      const assigned = await db.select({
        patientId: prostheticWorkOrders.patientId,
        serviceType: prostheticWorkOrders.serviceType,
      }).from(prostheticWorkOrders).where(and(
        inArray(prostheticWorkOrders.patientId, uniq(decidedDevice.map((r) => r.patientId))),
        sql`${prostheticWorkOrders.status} NOT IN ('completed','cancelled')`,
        //  البناءُ الأولي وحده. والصيانةُ عملٌ على جهازٍ قائم، فلا تُخرج
        //  خدمةً من طابور التخصيص — ولا COALESCE يُفلت صفّاً قديماً.
        sql`COALESCE(${prostheticWorkOrders.purpose}, 'initial_build') = 'initial_build'`,
      ));
      for (const a of assigned) assignedPairs.add(`${a.patientId}:${a.serviceType}`);
    }
    const stillAwaiting = decidedDevice.filter(
      (r) => !assignedPairs.has(`${r.patientId}:${r.caseType}`));

    const codeByPatient = new Map<number, { patientCode: string; name: string }>();
    {
      const ids = uniq(stillAwaiting.map((r) => r.patientId)).slice(0, MAX_LIST_ITEMS);
      const rows = ids.length
        ? await db.select({ id: patients.id, code: patients.patientCode, name: patients.name })
          .from(patients).where(and(inArray(patients.id, ids), activePatientDrizzle()))
        : [];
      for (const r of rows) codeByPatient.set(r.id, { patientCode: r.code, name: r.name });
    }
    out.awaitingExpertAssignment = {
      total: stillAwaiting.length,
      //  صفٌّ لكل (مريض، خدمة) — فالمريض ذو الخيطين يظهر بخدمته المنتظرة.
      items: stillAwaiting.slice(0, MAX_LIST_ITEMS)
        .map((r) => ({
          patientCode: codeByPatient.get(r.patientId)?.patientCode ?? null,
          name: codeByPatient.get(r.patientId)?.name ?? null,
          serviceType: r.caseType,
          serviceTypeLabel: serviceTypeLabel(r.caseType),
        }))
        .filter((i) => i.patientCode !== null),
      ...(stillAwaiting.length > MAX_LIST_ITEMS ? { truncated: true } : {}),
    };

    const activeOrders = await db.select({
      purpose: prostheticWorkOrders.purpose,
      currentStage: prostheticWorkOrders.currentStage,
    }).from(prostheticWorkOrders).where(and(
      sql`${prostheticWorkOrders.status} NOT IN ('completed','cancelled')`,
      //  مرضى السلّة خارجَ العدّ — كلوحة التصنيع وقائمتها (٢٠٢٦-٠٩-٢٥).
      belongsToActivePatientSql("prosthetic_work_orders"),
      scope === null ? sql`TRUE`
        : scope.length === 0 ? sql`FALSE`
          : inArray(prostheticWorkOrders.branchId, scope),
    ));
    out.manufacturing = {
      activeBuilds: activeOrders.filter((o) => (o.purpose ?? "initial_build") === "initial_build").length,
      activeMaintenance: activeOrders.filter((o) => o.purpose === "maintenance").length,
      readyForFitting: activeOrders.filter((o) => o.currentStage === "ready_for_fitting").length,
    };

    //  ══ طابور العلاج الطبيعي — **بالفرع لا بالموظّف** ══════════════════
    //  لا يوجد في النظام إسنادُ معالجٍ بعينه لمريض: `treatment_plans` خطّةُ
    //  مريضٍ لا ملكيّةُ موظّف. فاختراعُ «مرضاي» كان سيقسّم عملاً لا يقسّمه
    //  النظام أصلاً — والطابور بالفرع هو ما تعرضه الشاشات فعلاً.
    //
    //  **بلا شرطٍ إضافيّ هنا** — القائمةُ تحمل أسماءَ مرضى، والبوّابةُ
    //  الوحيدةُ لاسم مريضٍ هي `seesBranchPatientQueues` أعلاه (نفسها
    //  المفروضة على الكتلة كلّها). `canEnterSessions` **لا تُستعمَل شرطاً
    //  بديلاً** — تلك تفتح إدخال عدّادات أجهزةٍ مجهولة الهويّة
    //  (`server/sessions_module/routes.ts`) ولا تمنح رؤية اسم مريضٍ واحد في
    //  التطبيق الحيّ.
    {
      const activePhysio = await db.select({
        code: patients.patientCode, name: patients.name,
      }).from(patients)
        .innerJoin(patientCases, and(
          eq(patientCases.patientId, patients.id),
          eq(patientCases.caseType, "physiotherapy"),
          eq(patientCases.status, "active"),
        ))
        .where(and(
          activePatientDrizzle(),
          eq(patients.isPhysiotherapy, true),
          scope === null ? sql`TRUE`
            : scope.length === 0 ? sql`FALSE`
              : inArray(patients.branchId, scope),
        ))
        .orderBy(desc(patients.id));
      out.physiotherapy = {
        activePatients: activePhysio.length,
        items: activePhysio.slice(0, MAX_LIST_ITEMS)
          .map((r) => ({ patientCode: r.code, name: r.name })),
        ...(activePhysio.length > MAX_LIST_ITEMS ? { truncated: true } : {}),
      };
    }
  }

  return { ok: true, data: out };
}

// ══ ٥. patient_search — مرشَّحون قليلون، لا دليلَ مرضى بديل ═══════════════
//
// النطاقُ هنا «أعطني كلَّ مَن يشبه هذا الاسم» — قدرةُ دليلٍ حقيقية، فتُشترَط
// `canViewPatientRecords` (نفسُ حارس `patient_lookup`/`patient_clinical_summary`
// أعلاه — لا نسخةٌ ثانية من الشرط). خبيرٌ صِرف (بلا هذه الصلاحية افتراضاً)
// لا يصير له دليلُ مرضى بديل عبر المساعد لمجرّد أنه يستطيع مناداة أداة.
async function patientSearch(access: AiAccessContext, input: any): Promise<ToolOutcome> {
  if (!canViewPatientRecords(access)) {
    return denied("ليس لديك صلاحية البحث عن المرضى بالاسم — استعمل رمز المريض إن كان معك.");
  }
  const raw = strArg(input, "query");
  if (!raw || raw.length < 2) return denied("اكتب حرفين على الأقلّ من الاسم أو الرمز أو رقم الهاتف.");

  const scope = scopedBranchIds(access);
  //  ══ الفرعُ يُفرَض **قبل** القراءة، داخل شرط SQL نفسِه — لا ترشيحٌ بعد
  //  الجلب. فمريضٌ خارج النطاق لا يصل الاستعلام أصلاً، لا يظهر ثم يُحذَف.
  if (scope !== null && scope.length === 0) {
    return { ok: true, data: { query: raw, results: [] } };
  }

  const trigram = await hasTrigram(db);
  const built = buildPatientSearch(raw, { trigram });
  const branchCond = scope === null
    ? sql`TRUE`
    : sql`${patients.branchId} IN (${sql.join(scope.map((b) => sql`${b}`), sql`, `)})`;

  const rows = await db.select({
    code: patients.patientCode, name: patients.name, branchId: patients.branchId,
  }).from(patients)
    .where(and(activePatientDrizzle(), branchCond, built.where))
    //  ══ نفسُ نمط `GET /api/patients/registry` بالحرف — `built.rank`
    //  تعبيرٌ خام يحتاج `ASC` صريحاً، لا عموداً يفهم `asc()`/`desc()`.
    .orderBy(sql`${built.rank} ASC`, searchTieBreaker(raw, { trigram }))
    //  ══ سقفٌ ضيّق **بذاته** — أضيقُ من MAX_LIST_ITEMS المعتاد. هذه أداةُ
    //  ترشيحٍ لا قائمةَ عمل: خمسةٌ يكفون لاختيار المقصود، وأكثرُ منها يبدأ
    //  يشبه تصفّح سجلٍّ كامل بالاسم.
    .limit(5);

  const branchIds = Array.from(new Set(rows.map((r) => r.branchId)));
  const branchRows = branchIds.length
    ? await db.select({ id: branches.id, name: branches.name })
      .from(branches).where(inArray(branches.id, branchIds))
    : [];
  const branchNameById = new Map(branchRows.map((b) => [b.id, b.name]));

  return {
    ok: true,
    data: {
      query: raw,
      //  **لا رقمَ مريضٍ داخليّاً هنا** — الرمزُ العلنيّ وحده، كبقيّة الأدوات.
      results: rows.map((r) => ({
        patientCode: r.code, name: r.name, branch: branchNameById.get(r.branchId) ?? null,
      })),
      ...(rows.length === 5 ? { truncated: true } : {}),
    },
  };
}

// ══ فرعٌ مطلوبٌ من مدخل النموذج — للمسؤول العام فقط، ويفشل مغلَقاً ═══════
//
// **الغيابُ صحيحٌ** (كلّ الفروع، مع تفصيلٍ لكلّ فرع) — لكنّ **الحضورَ
// المشوَّه لا يتحوّل صمتاً إلى ذلك**. قبل هذا كان `Number(input?.branchId)`
// غيرَ المنتهي (نصٌّ غيرُ رقميّ، مثلاً) يسقط بصمتٍ إلى `null` ⟶ «كلّ
// الفروع» — فطلبٌ مشوَّه من نموذجٍ مخطئ أو خبيث كان يوسّع النطاق صامتاً
// بدل أن يُرفَض، وفرعاً كـ`0` أو رقماً سالباً أو كسرياً كان يمرّ إلى
// `effectiveScope` كأنه فرعٌ صالح فيُنتج تقريراً بفرعٍ لا وجود له (أصفارٌ
// مضلِّلة لا خطأٌ صريح). **وغيرُ المسؤول لا يُفحَص هنا إطلاقاً** —
// `branchId` من طلبه ليس سلطةً بحالٍ، تماماً كبقيّة الأدوات.
//
// ══ **الغيابُ ≠ الفراغ** (تصحيحٌ — مراجعةٌ حيّة) ═══════════════════════════
// `branchId: ""` كان يُقرأ مثل `undefined`/`null` تماماً — سلسلةٌ فارغة أو
// بياضٌ محض **وصلت صراحةً** في الطلب، وليست غياباً للمفتاح. المفتاحُ
// الغائب حقّاً هو الغيابُ الصحيح الوحيد؛ فراغٌ مُرسَل عمداً أو بالخطأ من
// النموذج يُرفَض الآن كأيّ قيمةٍ أخرى لا تصلح رقم فرع.
async function resolveAdminRequestedBranchId(
  access: AiAccessContext, input: any,
): Promise<{ ok: true; branchId: number | null } | { ok: false; error: string }> {
  if (!access.isAdmin) return { ok: true, branchId: null };
  const raw = input?.branchId;
  if (raw === undefined || raw === null) return { ok: true, branchId: null };
  //  ══ شكلٌ صريح فقط — لا بوليان ولا كائن ولا مصفوفة يُقبَل كرقم فرع ══
  if (typeof raw !== "number" && typeof raw !== "string") {
    return { ok: false, error: "رقم الفرع (branchId) غير صالح." };
  }
  //  ══ فراغٌ صريح **حضورٌ لا غياب** — يُرفَض لا يُقرأ «كلّ الفروع» ══
  if (typeof raw === "string" && raw.trim() === "") {
    return { ok: false, error: "رقم الفرع (branchId) لا يمكن أن يكون فارغاً." };
  }
  const n = Number(raw);
  //  صحيحٌ وموجبٌ فقط — صفرٌ أو سالبٌ أو كسريّ أو غيرُ رقميّ يُرفَض صراحةً.
  if (!Number.isInteger(n) || n <= 0) {
    return { ok: false, error: "رقم الفرع (branchId) يجب أن يكون عدداً صحيحاً موجباً." };
  }
  //  ══ وجودٌ فعليّ — لا فرعَ ملفَّقاً يُقرأ منه تقريرٌ بأصفار ══
  const allBranches = await storage.getBranches();
  if (!allBranches.some((b) => b.id === n)) {
    return { ok: false, error: `لا يوجد فرعٌ بالرقم ${n}.` };
  }
  return { ok: true, branchId: n };
}

// ══ ٦. operational_summary — أرقامٌ محسوبةٌ في الخادم، لا في النموذج ═════

async function operationalSummaryTool(access: AiAccessContext, input: any): Promise<ToolOutcome> {
  //  **الحارس أوّلاً وقبل أي قراءة** — نفسُ نمط `patient_finance` بالحرف:
  //  التقاريرُ صلاحيةٌ حقيقية في التطبيق (`canViewReports`، يحرسها
  //  `server/routes.ts` على كل نقطة تقرير)، لا مجرّد دورٍ. الأداة لا
  //  تُعرَض أصلاً لغير المخوَّل (`offeredTo` أدناه)، لكنّ النموذج قد يخترع
  //  اسمها فيُردّ هنا قبل أن تُلمس القاعدة.
  if (!(access.isAdmin || access.permissions?.canViewReports === true)) {
    return denied("التقارير التشغيلية متاحة لمن يملك صلاحية عرض التقارير فقط.");
  }
  //  حدٌّ أقصى ٩٢ يوماً (نحو ثلاثة أشهر) — يمنع مسحاً ضخماً غير مقصود.
  const range = resolveDateRange(input ?? {}, 92);
  if (!range.ok) return denied(range.error);
  //  فرعٌ من الطلب **لا يُعتمَد إلا للمسؤول**، ويفشل مغلَقاً إن شُوِّه.
  const branchResolved = await resolveAdminRequestedBranchId(access, input);
  if (!branchResolved.ok) return denied(branchResolved.error);
  const compare = input?.compare === true;

  const result = await getOperationalSummary({
    operationalBranches: scopedBranchIds(access),
    isAdmin: access.isAdmin,
    requestedBranchId: branchResolved.branchId,
    start: range.start, end: range.end,
    compare,
  });
  return { ok: true, data: result as unknown as Record<string, unknown> };
}

// ══ ٧. financial_summary — فوق `storage.getAccountingSummary` وحدها ══════

async function financialSummaryTool(access: AiAccessContext, input: any): Promise<ToolOutcome> {
  //  **الحارس أوّلاً** — نفسُ نمط `patient_finance` بالحرف: لا تُعرَض أصلاً
  //  لغير المخوَّل، والمنفِّذ يفحص ثانيةً على أي حال.
  if (access.mode !== "financial") {
    return denied("البيانات المالية في المساعد متاحة للمسؤول ولمدير الفرع (لفرعه) فقط.");
  }
  //  حدٌّ أقصى سنةٌ واحدة — يكفي أطول مقارنةٍ معقولة (شهرٌ مقابل شهر قبله
  //  مضروبةً باثني عشر) بلا مسحٍ غير محدود.
  const range = resolveDateRange(input ?? {}, 366);
  if (!range.ok) return denied(range.error);
  const branchResolved = await resolveAdminRequestedBranchId(access, input);
  if (!branchResolved.ok) return denied(branchResolved.error);
  const compare = input?.compare === true;

  const result = await getFinancialSummary({
    isAdmin: access.isAdmin, accessBranchId: access.branchId, requestedBranchId: branchResolved.branchId,
    start: range.start, end: range.end, compare,
  });
  return { ok: true, data: result as unknown as Record<string, unknown> };
}

// ══ ٧ب. المدقّقُ الماليّ — جردٌ ومطابقة، وكشفُ حركات (§4.cd) ══════════════════════════
//
// **النطاقُ نطاقُ `financial_summary` بالحرف**: غيرُ المسؤول على فرعه الماليّ (`access.branchId` — الفرعُ النشط في
// الجلسة)، و`branchId` من طلبه لا يُقرأ. والمسؤولُ وحده يختار فرعاً أو يترك كلَّ الفروع. وقاصةُ الدكتور للمسؤول وحده.

async function auditScope(access: AiAccessContext, input: any, maxDays: number) {
  if (access.mode !== "financial") return { ok: false as const, error: "التدقيقُ الماليّ في المساعد متاحٌ للمسؤول ولمدير الفرع (لفرعه) فقط." };
  const range = resolveDateRange(input ?? {}, maxDays);
  if (!range.ok) return { ok: false as const, error: range.error };
  const branchResolved = await resolveAdminRequestedBranchId(access, input);
  if (!branchResolved.ok) return { ok: false as const, error: branchResolved.error };
  const branchId = access.isAdmin
    ? (branchResolved.branchId ?? access.branchId ?? undefined)
    : (access.branchId ?? undefined);
  //  غيرُ المسؤول بلا فرعٍ ماليّ لا يصل هنا (وضعُه عامّ) — والحارسُ ثانيةً: لا «كلَّ الفروع» لغير المسؤول.
  if (!access.isAdmin && branchId === undefined) return { ok: false as const, error: "لا فرعَ ماليّاً محسوماً لجلستك." };
  return { ok: true as const, branchId, start: range.start, end: range.end };
}

async function financialAuditTool(access: AiAccessContext, input: any): Promise<ToolOutcome> {
  const sc = await auditScope(access, input, 366);
  if (!sc.ok) return denied(sc.error);
  const result = await financialAudit({ branchId: sc.branchId, start: sc.start, end: sc.end, includeDrBox: access.isAdmin });
  return { ok: true, data: result as unknown as Record<string, unknown> };
}

async function financialLedgerTool(access: AiAccessContext, input: any): Promise<ToolOutcome> {
  const sc = await auditScope(access, input, 366);
  if (!sc.ok) return denied(sc.error);
  const kind = input?.kind as LedgerKind;
  if (!LEDGER_KINDS.includes(kind)) return denied(`kind يجب أن يكون واحداً من: ${LEDGER_KINDS.join("، ")}`);
  const limitRaw = Number(input?.limit ?? 50);
  const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 100) : 50;
  const minAmount = input?.minAmount === undefined || input?.minAmount === null ? null : Number(input.minAmount);
  if (minAmount !== null && !Number.isFinite(minAmount)) return denied("minAmount يجب أن يكون رقماً.");
  const result = await financialLedger({
    branchId: sc.branchId, start: sc.start, end: sc.end, kind, limit, minAmount,
    department: strArg(input, "department"), category: strArg(input, "category"), text: strArg(input, "text"),
  });
  return { ok: true, data: result as unknown as Record<string, unknown> };
}

// ══ ٨. device_sales_summary — عددُ الأطراف المباعة، لا قيمتُها ══════════
//
// **عددٌ فقط.** لا مبلغَ ولا اسمَ مريضٍ ولا ملاحظة — الأداةُ تُجيب «كم»،
// لا «بكم» ولا «لمن». وتعريفُ «بِيع» وبرهانُه في `./device_sales.ts`.

async function deviceSalesSummaryTool(access: AiAccessContext, input: any): Promise<ToolOutcome> {
  //  **الحارس أوّلاً وقبل أي قراءة** — نفسُ حارس `operational_summary`
  //  بالحرف: صلاحيةُ التقارير الحقيقية، لا صلاحيةٌ مالية ولا افتراضُ دور.
  //  والأداةُ لا تُعرَض أصلاً لغير المخوَّل (`offeredTo` أدناه)، لكنّ
  //  النموذج قد يخترع اسمها فيُردّ هنا قبل أن تُلمس القاعدة.
  if (!(access.isAdmin || access.permissions?.canViewReports === true)) {
    return denied("عدد المبيعات متاح لمن يملك صلاحية عرض التقارير فقط.");
  }

  //  **الخادمُ يحسب التقويم** — «آخر ١٠ أيام» تصل رقماً لا تاريخين.
  const daysResolved = resolveDays(input?.days);
  if (!daysResolved.ok) return denied(daysResolved.error);
  const { start, end } = rangeForDays(daysResolved.days);

  //  ══ اسمُ الفرع — حضورٌ مشوَّهٌ يُرفَض ولا يُقرأ غياباً ══
  let branchId: number | null = null;
  let branchName: string | null = null;
  const rawName = input?.branchName;
  if (rawName !== undefined && rawName !== null) {
    if (typeof rawName !== "string" || rawName.trim() === "") {
      return denied("اسم الفرع (branchName) يجب أن يكون نصّاً غير فارغ.");
    }
    const resolved = await resolveBranchByName({
      name: rawName.trim(),
      isAdmin: access.isAdmin,
      operationalBranches: scopedBranchIds(access),
    });
    //  صفرُ مطابقاتٍ أو أكثرُ من واحدة ⟶ يُقال صراحةً ولا يُخمَّن فرع.
    if (!resolved.ok) return denied(resolved.error);
    branchId = resolved.branchId;
    branchName = resolved.branchName;
  }

  const result = await getDeviceSalesSummary({
    operationalBranches: scopedBranchIds(access),
    isAdmin: access.isAdmin,
    branchId, branchName,
    start, end, days: daysResolved.days,
  });
  return { ok: true, data: result as unknown as Record<string, unknown> };
}

// ══ ٨. training_catalog — كتالوجُ التدريب لهذه الجلسة بعينها ═════════════
//
// ══ «الموظّف لا يدرّب المساعد» (القسم أ من مهمّة التدريب) ═══════════════
// الأدواتُ الثلاث هنا **قراءةٌ** إلا واحدةً ضيّقة (`training_submit_answer`)
// تكتب تقدّم **صاحب الجلسة نفسه وحده** — لا معرفةً ولا مساراً ولا وحدة.
// المسؤولُ العام وحده يُنشئ المسارات والوحدات (عبر لوحة التحكّم)، والمحتوى
// يُبنى فوق المعرفة الموثوقة المعتمَدة لا فوق نصٍّ يخترعه المساعد.

async function trainingCatalog(access: AiAccessContext): Promise<ToolOutcome> {
  const [tracks, next] = await Promise.all([
    listAccessibleTracks(access), findNextIncompleteModule(access),
  ]);
  return { ok: true, data: { tracks: tracks as unknown as Record<string, unknown>[], next } };
}

// ══ ٩. training_lesson — درسُ وحدةٍ بعينها، **بلا إجابة الاختبار** ═══════

async function trainingLesson(access: AiAccessContext, input: any): Promise<ToolOutcome> {
  const moduleId = Number(input?.moduleId);
  if (!Number.isInteger(moduleId) || moduleId <= 0) {
    return denied("رقم الوحدة (moduleId) مطلوبٌ ويجب أن يكون عدداً صحيحاً موجباً.");
  }
  const result = await getModuleLesson({ moduleId, access });
  if (!result.ok) return denied(result.error);
  return { ok: true, data: result.lesson as unknown as Record<string, unknown> };
}

// ══ ١٠. training_submit_answer — **الكتابةُ الوحيدة المسموحة على هذا
// السجلّ**: تصحيحٌ حتميّ، لا حكمَ نموذج ══════════════════════════════════

async function trainingSubmitAnswer(access: AiAccessContext, input: any): Promise<ToolOutcome> {
  const moduleId = Number(input?.moduleId);
  if (!Number.isInteger(moduleId) || moduleId <= 0) {
    return denied("رقم الوحدة (moduleId) مطلوبٌ ويجب أن يكون عدداً صحيحاً موجباً.");
  }
  const answerText = strArg(input, "answerText");
  if (!answerText) return denied("نصُّ الإجابة مطلوب.");
  const result = await submitTrainingAnswer({ moduleId, answerText, access });
  if (!result.ok) return denied(result.error);
  return { ok: true, data: result.outcome as unknown as Record<string, unknown> };
}

// ══ السجلّ الثابت ════════════════════════════════════════════════════════

const CODE_ARG = {
  type: "object",
  properties: {
    patientCode: { type: "string", description: "رمز المريض العلني، مثل WB-02119" },
  },
  required: ["patientCode"],
} as const;

//  ══ بروتوكولاتُ العلاج الطبيعي (§4.cj) — للمستشيرين وحدهم ═══════════════════════════════════════
//  سؤالُ المالك «طفل عمره ٦ سنوات عنده شلل دماغي، شنو خطته وأجهزته ومدة علاجه؟» رُفض «خارج اختصاصي» ولم يبحث النموذجُ في
//  فهرس القدرات أصلاً. فأداةٌ مسمّاةٌ بغرضها، يراها النموذجُ في قائمته، تبحث بالكلمات (العربية مطبَّعةً والإنكليزية) وتُرجع
//  موجزَ الأقرب بلغة السؤال — **وبقاعدة الشاشة نفسِها** (`canConsultProtocols`).
async function physioProtocolLookup(a: AiAccessContext, input: any): Promise<ToolOutcome> {
  const query = typeof input?.query === "string" ? input.query.slice(0, 300) : "";
  if (!query.trim()) return denied("اذكر اسمَ الحالة (بالعربية أو الإنكليزية).");
  const ageGroup = isAgeGroup(input?.ageGroup) && input.ageGroup !== "all" ? input.ageGroup : null;
  const lang = input?.lang === "en" ? "en" : "ar";
  const matches = await searchProtocols(query, ageGroup);
  if (!matches.length) {
    return { ok: true, data: { protocols: [], note: lang === "en"
      ? "No protocol in the library matches this condition. Say so plainly — do not invent a plan, devices or durations."
      : "لا بروتوكولَ في المكتبة يطابق هذه الحالة — قل ذلك صراحةً ولا تخترع خطّةً ولا أجهزةً ولا مدّة." } };
  }
  const best = matches.filter((m) => m.score === matches[0].score).slice(0, 2);
  const briefs = (await Promise.all(best.map((m) => protocolBrief(m.id, lang, a.branchId)))).filter(Boolean);
  return {
    ok: true,
    data: {
      protocols: briefs.map((b) => b!.protocol),
      otherMatches: matches.slice(best.length).map((m) => ({ id: m.id, title: lang === "en" ? m.titleEn : m.titleAr, ageGroup: m.ageGroup, status: m.status })),
      howToAnswer: lang === "en"
        ? "Answer in English from these fields only: dose (sessions/week, weeks, minutes), each device with its evidence grade, minutes and parameters, goals, exercises, contraindications. If status is draft, say clearly it is a draft not yet approved by the physiotherapy supervisor."
        : "أجب بالعربية من هذه الحقول وحدها: الجرعة (جلسات/أسبوع · أسابيع · دقائق)، وكلُّ جهازٍ بدرجته ودقائقه ومعاملاته، والأهداف والتمارين والموانع. وإن كان status = draft فقل صراحةً إنه مسوّدةٌ لم يعتمدها المشرفُ العام.",
    },
  };
}

interface ToolEntry {
  spec: AiToolSpec;
  /** هل تُعرَض لهذه الجلسة أصلاً. */
  offeredTo: (a: AiAccessContext) => boolean;
  //  `ctx` **اختياريٌّ عمداً**: كلُّ أداةٍ قائمة تتجاهله وتبقى كما هي
  //  حرفاً، ولا مُستدعٍ قديم ينكسر. ولا تقرؤه إلا أداتا القدرات.
  run: (a: AiAccessContext, input: any, ctx?: CapabilityContext) => Promise<ToolOutcome>;
}

//  **بلا نموذجٍ أصلي**: بحثٌ عادي في كائنٍ عادي يجد `__proto__` و
//  `constructor` و `toString` — فيمرّ الاسم المخترَع بفحص «موجود؟» ثمّ
//  ينهار على `offeredTo is not a function`. والانهيار على مدخلٍ يتحكّم به
//  النموذج عيبٌ بذاته. `Object.create(null)` يجعل السجلّ لا يحوي إلّا ما
//  وُضع فيه. (أمسكه اختبار `__proto__` في `test:ai-tools`.)
const REGISTRY: Record<string, ToolEntry> = Object.assign(
  Object.create(null) as Record<string, ToolEntry>,
  {
  patient_lookup: {
    spec: {
      name: "patient_lookup",
      description:
        "حالةُ مريضٍ الحيّة برمزه العلني (WB-xxxxx): بياناته الأساسية، وما ينتظر من معاينات، "
        + "وحلقات أجهزته، وأوامر تصنيعه الفعّالة، وآخر زياراته. بلا أي مبلغ. متاحةٌ فقط لمن "
        + "يملك صلاحية عرض المرضى. استعملها كلّما ذكر المستخدم رمزاً مثل WB-02119 ولو لم يطلب الأداة صراحةً.",
      input_schema: CODE_ARG as any,
    },
    //  ══ **ليست متاحةً للجميع** — نفسُ بوّابة سجلّ المرضى في التطبيق
    //  (`canViewPatients`)، لا افتراضَ مصادقةٍ أو دور. راجع
    //  `canViewPatientRecords` أعلاه.
    offeredTo: (a) => canViewPatientRecords(a),
    run: patientLookup,
  },
  patient_clinical_summary: {
    spec: {
      name: "patient_clinical_summary",
      description:
        "الخلاصةُ السريرية لمريض من مصدرين مستقلّين لا يتبادلان: patientFileClinicalFacts "
        + "(حقائقُ ملفّه المسجَّلة لكلّ اختصاصٍ يحمله — التشخيص/الحالة، الإصابات، نوع العلاج، "
        + "جهة الإصابة، مواصفات الجهاز — موجودةٌ بصرف النظر عن وجود معاينةٍ موقّعة)، وexams "
        + "(المعاينات الطبية الموقّعة فقط، بتشخيصها ووصفتها وتاريخها وطبيبها). وhasSignedExam "
        + "يقول صراحةً لكلّ اختصاصٍ يحمله المريض: true إن وُقّعت له معاينة، false إن لم تُوقَّع بعد، "
        + "null إن كان لا يحمل هذا الاختصاص أصلاً. **«لا توجد معاينة موقّعة» ليست «لا يوجد تشخيص» "
        + "— أبلغ عن الحقيقتين معاً من مصدريهما ولا تخلطهما ولا تفترض أن غياب المعاينة يعني غياب "
        + "التشخيص.** بلا أي مبلغ. متاحةٌ فقط لمن يملك صلاحية عرض المرضى. استعملها حين يُسأل عن "
        + "التشخيص أو الحالة أو الإصابات أو الخطة العلاجية.",
      input_schema: CODE_ARG as any,
    },
    offeredTo: (a) => canViewPatientRecords(a),
    run: patientClinicalSummary,
  },
  patient_finance: {
    spec: {
      name: "patient_finance",
      description:
        "الملخّص المالي لمريض: كلفته الكلّية والمدفوع والمتبقّي والفواتير غير المسدّدة.",
      input_schema: CODE_ARG as any,
    },
    //  **لا تُعرَض أصلاً لغير المخوَّل** — والمنفِّذ يفحص ثانيةً على أي حال.
    offeredTo: (a) => a.mode === "financial",
    run: patientFinance,
  },
  my_worklist: {
    spec: {
      name: "my_worklist",
      description:
        "عملُ المستخدم الحالي الآن: مَن ينتظر معاينته إن كان طبيباً، وأوامرُ التصنيع المسنَدة "
        + "إليه إن كان خبيراً، وطوابيرُ فرعه بأسماء المرضى إن كان يملك صلاحية عرض المرضى. "
        + "بلا وسائط، وبلا أي مبلغ.",
      input_schema: { type: "object", properties: {} } as any,
    },
    offeredTo: () => true,
    run: (a) => myWorklist(a),
  },
  patient_search: {
    spec: {
      name: "patient_search",
      description:
        "بحثٌ عن مريضٍ بالاسم (أو جزءٍ منه) أو الهاتف حين لا يملك المستخدم رمزه — يُرجع "
        + "أقصى خمسة مرشَّحين برموزهم العلنية وأسمائهم وفروعهم فقط. استعملها حين يذكر "
        + "المستخدم اسماً لا رمزاً، ثم نادِ patient_lookup على الرمز الذي يختاره المستخدم.",
      input_schema: {
        type: "object",
        properties: {
          query: { type: "string", description: "اسمٌ كاملٌ أو جزئيّ، أو رقم هاتف" },
        },
        required: ["query"],
      } as any,
    },
    //  ══ خلافاً لبقيّة الأدوات: ليست متاحةً للجميع — راجع تعليق الدالّة.
    offeredTo: (a) => canViewPatientRecords(a),
    run: patientSearch,
  },
  operational_summary: {
    spec: {
      name: "operational_summary",
      description:
        "ملخّصٌ تشغيليّ لفترة (مرضى جدد، زيارات، جلسات علاج طبيعي) بالإضافة إلى حالةٍ **الآن** "
        + "لا تتبع الفترة (طابور المعاينة، أوامر التصنيع النشطة، مرضى العلاج الطبيعي "
        + "activePhysiotherapyPatientsNow ذوو الحالة النشطة) ضمن نطاق فروع المستخدم. متاحةٌ "
        + "فقط لمن يملك صلاحية عرض التقارير. مع compare اختياريّ: comparison.metrics تحمل "
        + "newPatients/visits/physiotherapySessions (لا مقاييس «الآن») — كلُّ حقلٍ منها كائنٌ "
        + "**محسوبٌ بالكامل في الخادم**: currentValue وpreviousValue (رقما الفترتين) وdelta "
        + "(الفرقُ الجاهز = currentValue − previousValue) وpercentChange (النسبةُ الجاهزة، أو "
        + "null حين previousValue=0 فلا نسبةَ ذاتَ معنى). **انقل هذه الأرقامَ كما هي ولا تحسبها "
        + "بنفسك، ولا تخترع نسبةً حين percentChange تصل null.** comparison.start/end تاريخُ "
        + "الفترة السابقة. المسؤولُ العام وحده يستطيع تمرير branchId لتضييق النطاق أو تركه لرؤية "
        + "كلّ الفروع مع تفصيلٍ لكلّ فرع — غيابُه (لا يُرسَل) وحده يعني كلّ الفروع؛ فارغٌ أو غير "
        + "صحيح من المسؤول يُرفَض صراحةً بدل أن يتحوّل صمتاً إلى كلّ الفروع.",
      input_schema: {
        type: "object",
        properties: {
          startDate: { type: "string", description: "YYYY-MM-DD — افتراضاً اليوم" },
          endDate: { type: "string", description: "YYYY-MM-DD — افتراضاً نفس startDate أو اليوم" },
          branchId: { type: "number", description: "للمسؤول العام فقط — رقم فرعٍ صحيحٍ موجود لتضييق النطاق" },
          compare: { type: "boolean", description: "قارن مقاييس الفترة (لا حالة الآن) بالفترة السابقة بنفس الطول" },
        },
      } as any,
    },
    //  ══ **ليست متاحةً للجميع** — التقاريرُ صلاحيةٌ حقيقية (`canViewReports`)
    //  لا افتراضَ دورٍ. لا يُشتقّ من الدور وحده (موظّفُ استقبالٍ بلا هذا
    //  العَلَم يبقى محجوباً حتى لو كان دوره يوحي بخلاف ذلك).
    offeredTo: (a) => a.isAdmin || a.permissions?.canViewReports === true,
    run: operationalSummaryTool,
  },
  financial_summary: {
    spec: {
      name: "financial_summary",
      description:
        "ملخّصٌ ماليّ لفترة محدَّدة، بخمسة حقول لا تتبادل: salesValue (قيمةُ المبيعات — قيودُ "
        + "الكلفة المسجَّلة في الفترة، ولو لم تُقبض بعد)، وrevenue (الإيرادُ الفعليّ — النقدُ "
        + "المقبوضُ فعلاً في الفترة)، وexpenses (المصاريف)، وnet (الصافي = revenue − expenses)، "
        + "وuncollectedSalesValue (= salesValue − revenue **لهذه الفترة بعينها**، محسوبةٌ جاهزةً — "
        + "«قيمةُ مبيعات الفترة التي لم تتحوّل إلى قبضٍ فعليّ في نفس الفترة»؛ **ليست** "
        + "outstandingLifetime، ولا تُحسَب بطرح salesValue−revenue يدوياً مهما بدا الحساب بسيطاً — "
        + "استعمل الحقل الجاهز دائماً). **المبيعات ليست إيراداً حتى تُقبض**: سؤالٌ عن «الإيراد» "
        + "يُجاب من revenue لا salesValue، وسؤالٌ عن «كم بعنا» أو «قيمة المبيعات» يُجاب من "
        + "salesValue لا revenue. current وbyBranch يحملان أيضاً outstandingLifetime/"
        + "collectionRateLifetime — رصيدٌ مستحقّ ونسبةُ تحصيلٍ **إجماليّان حتى الآن**، لا رقمَي "
        + "الفترة. مع مقارنةٍ اختيارية بالفترة السابقة بنفس الطول (compare): comparison.metrics "
        + "تحمل salesValue/revenue/expenses/net/uncollectedSalesValue — كلُّ حقلٍ كائنٌ "
        + "**محسوبٌ بالكامل في الخادم**: currentValue وpreviousValue وdelta (الفرقُ الجاهز) "
        + "وpercentChange (النسبةُ الجاهزة، أو null حين previousValue=0). **انقل هذه الأرقامَ كما "
        + "هي ولا تحسبها بنفسك، ولا تجمع ولا تطرح، ولا تخترع نسبةً حين percentChange تصل null.** "
        + "**وبلا** outstandingLifetime/collectionRateLifetime في comparison.metrics، إذ لم تُقاسا "
        + "في الفترة السابقة أصلاً؛ لا يُستنتَج رصيدٌ أو نسبةُ تحصيلٍ «كما كانا في الفترة السابقة». "
        + "وcurrent وكلُّ صفٍّ في byBranch يحملان byDepartment — تفصيلُ **الفترة نفسِها** بالأقسام: "
        + "prosthetic وmedical_support وphysiotherapy وlegacyDevicesUnsplit (أجهزةٌ قديمة غير "
        + "مقسَّمة) وunclassified (غير مبوَّب)، لكلٍّ label عربيّ وsalesValue (ما بِيع) وrevenue "
        + "(ما قُبض) بنفس التفريق أعلاه. **مجموعُ الخمسة يساوي الإجماليّ أصلاً فلا تجمعه ولا "
        + "تطرحه**، ومالُ الأجهزة كلِّه جاهزٌ في devicesCombined (تجميعٌ مشتقّ — **ليس دلواً "
        + "سادساً ولا يُجمع مع byDepartment**). وrevenue تصل null في legacyDevicesUnsplit: "
        + "**مبيعاتٌ فقط بلا نظيرٍ مقبوضٍ مقاس** — لا تقرأها صفراً ولا توزّعها بالتخمين. "
        + "**ولا مصاريفَ ولا صافيَ لقسمٍ بعينه** (المصاريف إجماليةٌ للفترة)، فلا يُقال إن قسماً "
        + "رابحٌ أو خاسر. "
        + "ضمن النطاق الماليّ للمستخدم. متاحةٌ للمسؤول ولمدير الفرع (لفرعه) فقط. المسؤولُ العام وحده "
        + "يستطيع طلب فرعٍ بعينه أو كلّ الفروع — وbranchId غائبٌ (لا يُرسَل) وحده يعني كلّ الفروع؛ "
        + "فارغٌ أو غير صحيح من المسؤول يُرفَض صراحةً بدل أن يتحوّل صمتاً إلى كلّ الفروع.",
      input_schema: {
        type: "object",
        properties: {
          startDate: { type: "string", description: "YYYY-MM-DD — افتراضاً اليوم" },
          endDate: { type: "string", description: "YYYY-MM-DD — افتراضاً نفس startDate أو اليوم" },
          branchId: { type: "number", description: "للمسؤول العام فقط — رقم فرعٍ لتضييق النطاق" },
          compare: { type: "boolean", description: "قارن بالفترة السابقة بنفس الطول" },
        },
      } as any,
    },
    offeredTo: (a) => a.mode === "financial",
    run: financialSummaryTool,
  },
  financial_audit: {
    spec: {
      name: "financial_audit",
      description:
        "**جردٌ وتدقيقٌ ماليّ لفترة** — نادِها لكلّ طلب «جرد» أو «دقّق» أو «تقرير تدقيق» أو «راجع الحسابات» أو «هل الأرقام سليمة». "
        + "تُرجع **كلَّ شيءٍ محسوباً في الخادم**: totals (cashIn الوارد المقبوض، expenses، net الصافي، salesValue قيمة المبيعات، "
        + "reductions التصحيحات، ownerDrawings نسبةُ الدكتور — مسحوباتُ المالك وليست مصروفاً، netAfterOwnerDrawings)، "
        + "وownerDrawings بنسبة كلّ فرع، وcashIn (عددُ الدفعات، وتوزيعُها بالأقسام بنسبها، والأكبر، وأكثرُ الأيام، والدفعاتُ بلا قسم)، "
        + "وexpenses (بالأبواب بنسبها، وبالأقسام، والأكبر، والمكرّرُ المحتمل duplicates، وما بلا وصف withoutDescription، "
        + "وما كُتب بعد يومه بأكثر من ثلاثة أيام enteredLate)، وcashBooks (لكلّ دفترٍ: متبقّي البداية والنهاية والوارد والمصاريف "
        + "والتحويل إلى قاصة الدكتور ونسبتُه ورصيدُ النسبة، والأيامُ التي نزل فيها المتبقّي تحت الصفر، وأيامُ نسبة المستشفى غير المطابقة)، "
        + "وdebts (الديون وأكبرُ المدينين وأرصدةُ المرضى الدائنة)، وchanges (تعديلُ القيود المالية وحذفُها: مَن وكم ومتى)، "
        + "وanomalies (تنبيهاتُ كاشف الشذوذ في الفترة)، وchecks — **المطابقاتُ محكومةٌ في الخادم** لكلٍّ status: ok/warn/fail وdetail، "
        + "وsummary بعددها. وdrBox (قاصةُ الدكتور) للمسؤول وحده. "
        + "**انقل الأرقامَ والأحكامَ كما هي، ولا تجمع ولا تطرح ولا تحسب نسبةً بنفسك.** "
        + "النطاق: مديرُ الفرع على فرعه النشط وحده؛ والمسؤولُ يحدّد branchId أو يتركه لكلّ الفروع. أقصى مدى سنة.",
      input_schema: {
        type: "object",
        properties: {
          startDate: { type: "string", description: "YYYY-MM-DD — افتراضاً اليوم" },
          endDate: { type: "string", description: "YYYY-MM-DD — افتراضاً نفس startDate أو اليوم" },
          branchId: { type: "number", description: "للمسؤول العام فقط — رقم فرعٍ لتضييق النطاق" },
        },
      } as any,
    },
    offeredTo: (a) => a.mode === "financial",
    run: financialAuditTool,
  },
  financial_ledger: {
    spec: {
      name: "financial_ledger",
      description:
        "**كشفُ حركاتٍ بالسطور** — لِـ«اجرد لي …» و«اعطني كلَّ …» و«كم صرفنا على …» و«من حذف …». "
        + "kind: payments (دفعات المرضى) · expenses (المصاريف) · cash_book_entries (سطورُ الدفتر غير المصاريف: وارد آخر، "
        + "تحويل إلى قاصة الدكتور، استلام النسبة) · changes (تعديلُ القيود المالية وحذفُها). "
        + "مرشّحاتٌ اختيارية: department (قسمٌ للدفعات أو المصاريف: أطراف/مساند/علاج طبيعي/مشترك)، category (باب المصروف "
        + "بالعربية أو رمزه، أو نوع سطر الدفتر)، text (بحثٌ في الاسم والرمز والوصف، أو اسم الموظّف في changes)، minAmount، "
        + "limit (افتراضاً 50 وأقصاه 100). **matchedCount وmatchedTotal محسوبان على كلّ ما طابق لا على المعروض وحده** — "
        + "أجب بالمجموع منهما، واذكر إن كان الكشفُ مقطوعاً (truncated). وفي changes يكون matchedTotal مجموعَ المبالغ قبل التعديل/الحذف. "
        + "النطاقُ كنطاق financial_audit.",
      input_schema: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["payments", "expenses", "cash_book_entries", "changes"] },
          startDate: { type: "string", description: "YYYY-MM-DD" },
          endDate: { type: "string", description: "YYYY-MM-DD" },
          department: { type: "string" },
          category: { type: "string" },
          text: { type: "string" },
          minAmount: { type: "number" },
          limit: { type: "number" },
          branchId: { type: "number", description: "للمسؤول العام فقط" },
        },
        required: ["kind"],
      } as any,
    },
    offeredTo: (a) => a.mode === "financial",
    run: financialLedgerTool,
  },
  device_sales_summary: {
    spec: {
      name: "device_sales_summary",
      description:
        "**عددُ** الأطراف الصناعية الكاملة المباعة خلال آخر `days` يوماً (بتقويم بغداد، "
        + "ينتهي اليوم) — للأسئلة مثل «كم طرف تم بيعه في مركز بغداد خلال آخر عشرة أيام؟». "
        + "**لا تحسب التواريخ بنفسك**: أرسل عدد الأيام فقط، والخادمُ يحسب المدى ويُعيده في "
        + "startDate/endDate. **عددٌ فقط بلا أيّ مبلغ** — لا أسعارَ ولا أسماءَ مرضى. "
        + "و«بِيع» هنا = أمرُ تصنيعٍ لطرفٍ صناعيّ بغرض بناءٍ أوّليّ، مرتبطٌ بحلقة جهازٍ "
        + "طلبُها جهازٌ كامل، وغيرُ مُبطَلٍ إدارياً — **فالصيانةُ لا تُعَدّ، وبيعُ جزءٍ "
        + "(قالب/ركبة/قدم/سيليكون) لا يُعَدّ، والعمليةُ المُصحَّحة إدارياً لا تُعَدّ**. "
        + "وbranchName اختياريّ بالاسم البشريّ («بغداد») ويُحَلّ ضمن نطاقك وحده: اسمٌ لا "
        + "يطابق فرعاً واحداً بالضبط يُردّ بخطأ صريح — **لا تخمّن فرعاً ولا رقماً حينئذٍ**. "
        + "**ومرّر اسمَ الفرع وحده لا العبارةَ كاملة**: «مركز بغداد» أو «فرع بغداد» ⟵ "
        + "branchName=\"بغداد\" — «مركز» و«فرع» كلمتان عامّتان ليستا من الاسم. "
        + "وبتركه: المسؤولُ العام يحصل على كلّ الفروع مع byBranch، وغيرُه على نطاقه وحده. "
        + "وunclassifiedLegacyOrders أوامرُ قديمة بلا هويّة جهاز لا يمكن إثباتُ نوعها — "
        + "**غيرُ مُضافةٍ إلى العدّ**، فاذكرها للقارئ حين تكون أكبر من صفر. "
        + "\n\n**وbyCategory يُفصّل ما بِيع فعلاً** — صفٌّ لكلّ صنف بعنوانٍ عربيّ جاهز "
        + "(label) وعددٍ (sold)، بالأكثر مبيعاً أوّلاً. فمنه تُجاب أسئلةُ الأصناف كلُّها: "
        + "**الأطرافُ الكاملة مفصَّلةً بنوع البتر** (احادي · ثنائي · اطراف سليكونية تعويضية · متعدد — أطرافٌ مختلفة على المريض نفسِه)، "
        + "**والسليكونيُّ مفصَّلٌ بجزئه** (اصبع · كف · قدم · اذن · انف · محجر عين) — فسؤالُ «كم "
        + "إصبعاً سليكونياً بِيع؟» جوابُه صفُّ «اطراف سليكونية تعويضية — اصبع». **وكلُّ "
        + "جزءٍ يُباع مفرداً** باسمه (القالب · السليكون · الركبة · التيوب · الأدابتر · القدم "
        + "· الغلاف الإسفنجي · غلاف القدم). **والمساندُ الطبية الكاملة** صنفٌ قائم. "
        + "وtotals يحمل ثلاثةَ مجاميعَ جاهزة (prostheticFullDevices · prostheticComponents "
        + "· medicalSupportDevices) — **انقلها كما هي ولا تجمع بنفسك**. "
        + "\n**وtotalSold يبقى الأطرافَ الكاملة وحدها** (= totals.prostheticFullDevices)، "
        + "فلا تقل «إجمالي المبيعات» عنه وقد بِيعت أجزاءٌ ومساند. "
        + "\n**والصيانةُ ليست بيعاً فلا تظهر في أيّ صنف** — إن سُئلت عن عدد الصيانات فقل "
        + "إن هذه الأداة لا تعدّها. **وصنفُ «نوعٌ غير مسجَّل» ليس صفراً ولا تخميناً**: "
        + "أجهزةٌ بِيعت فعلاً ولم يُسجَّل نوعُ بترها في معاينتها — اذكرها كما هي ولا "
        + "توزّعها على الأنواع.",
      input_schema: {
        type: "object",
        properties: {
          days: {
            type: "number",
            description: `عدد الأيام حتى اليوم (مثال: 10 لِـ«آخر عشرة أيام»). افتراضاً 30، وبحدٍّ أقصى ${MAX_SALES_DAYS}.`,
          },
          branchName: {
            type: "string",
            description: "اسمُ الفرع كما ينطقه المستخدم، مثل «بغداد» — اختياريّ.",
          },
        },
      } as any,
    },
    //  ══ **صلاحيةُ تقاريرَ لا صلاحيةٌ مالية** — عددٌ تشغيليّ لا مبلغ.
    offeredTo: (a) => a.isAdmin || a.permissions?.canViewReports === true,
    run: deviceSalesSummaryTool,
  },
  physio_attendance_report: {
    spec: {
      name: "physio_attendance_report",
      description: "**جلساتُ مرضى العلاج الطبيعي بأيّ عدد جلساتٍ وفي أيّ فرعٍ وأيّ فترة**: كم مريضاً أخذ N جلسة، ومتى باشر كلُّ مريض وكم جلسةً "
        + "أخذ، وكم انقطعوا بعد كذا جلسة وكم استمرّوا. **هي أداةُ كلّ سؤالٍ عن عدد الجلسات أو المباشرة أو الانقطاع أو الاستمرار في العلاج الطبيعي**، "
        + "لا read_capability. العددُ جلساتٌ حُضرت فعلاً لا مشتراة. "
        + "المعاملات كلُّها اختيارية: branchName (بلا فرع = كل الفروع للمسؤول؛ و«بغداد» تشمل فرعَيها)، وfrom/to بتوقيت بغداد YYYY-MM-DD "
        + "تحسبهما أنت من تاريخ اليوم المعطى لك («الشهر الماضي» ⟵ أوّلُه وآخرُه)، وbasis: start (الافتراض — من باشروا في الفترة، بكلّ جلساتهم منذ باشروا) "
        + "أو attended (من حضروا في الفترة، والعددُ ما حضروه فيها: «كم مريضاً أخذ 5 جلسات خلال تشرين؟»)، وminSessions/maxSessions (للعدد بالضبط ضعهما "
        + "متساويين؛ «أكثر من 5» ⟵ minSessions=6)، وstatus (stopped المنقطعون · continuing المستمرّون · finished من أنهى الأخصائيُّ خطّتَهم)، "
        + "وinactiveDays (الافتراض 30 — غيّره إن ذكر السائلُ مدّةً أخرى للانقطاع). "
        + "**ولسؤال «كم انقطعوا بعد N جلسة وكم استمرّوا؟»** نادِها بـafterSessions=N بلا status وبلا minSessions/maxSessions واقرأ afterSessions في الجواب (كاملٌ لأيّ عدد؛ وbySessionCount قد تُقصّ): stopped من توقّفوا عنده بالضبط، "
        + "وcontinuing من هم عنده وما زالوا يحضرون، وbeyond من أكملوا بعده. **ولا تجمع ولا تطرح بنفسك.**",
      input_schema: {
        type: "object",
        properties: {
          branchName: { type: "string", description: "اسم الفرع كما ينطقه المستخدم، مثل «كربلاء»." },
          from: { type: "string", description: "أوّل يوم YYYY-MM-DD." },
          to: { type: "string", description: "آخر يوم YYYY-MM-DD (شامل)." },
          basis: { type: "string", enum: ["start", "attended"] },
          minSessions: { type: "number", description: "أقلّ عدد جلسات." },
          maxSessions: { type: "number", description: "أكثر عدد جلسات." },
          afterSessions: { type: "number", description: "N في سؤال «كم انقطعوا بعد N جلسة وكم استمرّوا؟»." },
          status: { type: "string", enum: ["all", "stopped", "continuing", "finished"] },
          inactiveDays: { type: "number", description: "بعد كم يوماً بلا جلسةٍ يُعدّ منقطعاً (7–730)." },
          sort: { type: "string", enum: ["start", "sessions", "last", "name", "branch", "status"] },
          dir: { type: "string", enum: ["asc", "desc"] },
        },
      } as any,
    },
    offeredTo: (a) => attendanceScope(a).ok,
    run: physioAttendanceTool,
  },
  new_patients_report: {
    spec: {
      name: "new_patients_report",
      description: "**المرضى الجدد في فترةٍ وفرع، وكم منهم حقّق شرطاً**: دفع لأكثر من N جلسة علاجٍ طبيعي، أو دفع أكثر من مبلغ، أو قُدّم له أكثر من N زيارة. **وكم منهم باشر** جاهزٌ في started دائماً (لا يعتمد على الدفع، وصباحيّ ومسائيّ من ساعة التسجيل). "
        + "**ومع كلّ عددٍ مصدرُ المرضى** (فيسبوك، الأطباء…) في newPatientsBySource وbySource داخل started وكلّ شرط. "
        + "**هي أداةُ كلّ سؤالِ «كم واحد منهم…» بعد سؤالٍ عن المرضى الجدد** (ومجموعُها يطابق newPatients في operational_summary)، لا read_capability ولا "
        + "physio_attendance_report. **واحمل الفترةَ والفرعَ والقسمَ من السؤال السابق في المحادثة** ولا تُعد سؤال المستخدم عنها. "
        + "المعاملات: from/to بتوقيت بغداد YYYY-MM-DD تحسبهما أنت من تاريخ اليوم («هذا الشهر» ⟵ من أوّله إلى اليوم)، وbranchName (بلا فرع = كلّ نطاق السائل)، "
        + "وdepartment اختياريّ. **والحدودُ «أكثر من» تماماً**: «أكثر من 3» ⟵ 3، و«3 فأكثر» ⟵ 2، و«أكثر من 100 ألف» ⟵ paidAmountMoreThan=100000. "
        + "وتُمرَّر أكثرُ من واحدةٍ معاً: لكلٍّ عددُه في conditions، ومَن حقّقها كلَّها في patientsMeetingAllConditions.",
      input_schema: {
        type: "object",
        properties: {
          from: { type: "string", description: "أوّل يوم تسجيل YYYY-MM-DD." },
          to: { type: "string", description: "آخر يوم تسجيل YYYY-MM-DD (شامل)." },
          branchName: { type: "string", description: "اسم الفرع كما ينطقه المستخدم." },
          department: { type: "string", enum: ["physiotherapy", "prosthetic", "medical_support"] },
          paidSessionsMoreThan: { type: "number", description: "دفع لأكثر من هذا العدد من جلسات العلاج الطبيعي." },
          paidAmountMoreThan: { type: "number", description: "دفع أكثر من هذا المبلغ بالدينار." },
          visitsMoreThan: { type: "number", description: "قُدّم له أكثر من هذا العدد من الزيارات." },
        },
        required: ["from", "to"],
      } as any,
    },
    offeredTo: (a) => a.isAdmin || a.permissions?.canViewReports === true,
    run: newPatientsTool,
  },
  training_catalog: {
    spec: {
      name: "training_catalog",
      description:
        "مساراتُ التدريب المتاحة لهذه الجلسة بعينها — حسب قدراتها الحقيقية من الصلاحيات، لا كلَّ المسارات "
        + "الموجودة. كلُّ مسارٍ يحمل وحداته وحالةَ كلٍّ منها (not_started/started/completed/needs_review/"
        + "practice_only)، وnext يقول أقرب وحدةٍ غيرِ منجَزة عبر كلّ المسارات — استعملها لسؤال «وين وصلت "
        + "بالتدريب؟» أو «كمّل تدريبي من آخر مكان». استعمل هذه الأداة حين يطلب الموظّف تدريباً أو دليلاً "
        + "لوظيفته («دربني»، «أنا موظف جديد»، «ما الذي يجب أن أتعلمه؟»)، أو يسأل عن تقدّمه. بلا وسائط، وبلا أي مبلغ.",
      input_schema: { type: "object", properties: {} } as any,
    },
    //  **متاحةٌ للجميع** — نفسُ my_worklist: القائمةُ نفسُها تُشتقّ من قدرات
    //  الجلسة، فموظّفٌ بلا أي قدرةٍ خاصّة يبقى يرى ما هو «general» فقط.
    offeredTo: () => true,
    run: (a) => trainingCatalog(a),
  },
  training_lesson: {
    spec: {
      name: "training_lesson",
      description:
        "درسُ وحدةٍ تدريبية بعينها (moduleId من training_catalog): عنوانُها ومحتواها المبنيّ من المعرفة "
        + "الموثوقة المعتمَدة **الحالية** (لا نسخةٍ قديمة ولو عُدِّلت المقالة لاحقاً)، وأهدافُ التعلّم إن "
        + "وُجدت، وسؤالُ الاختبار النصّي فقط **بلا إجابته أو معاييرها** — تلك تبقى في الخادم دوماً. فتحُ "
        + "الدرس يسجّل بدءَ الوحدة تلقائياً، ولوحدةٍ بلا اختبار (أو تدريبٍ عمليّ بحت) يسجّلها منجَزةً مباشرة "
        + "بلا حاجة لتصحيح. استعملها بعد أن يختار الموظّف وحدةً من نتيجة training_catalog.",
      input_schema: {
        type: "object",
        properties: { moduleId: { type: "number", description: "رقم الوحدة، من نتيجة training_catalog" } },
        required: ["moduleId"],
      } as any,
    },
    offeredTo: () => true,
    run: trainingLesson,
  },
  training_submit_answer: {
    spec: {
      name: "training_submit_answer",
      description:
        "تصحيحُ إجابة الموظّف عن سؤال اختبار وحدةٍ فتحتَها بـtraining_lesson — **تصحيحٌ حتميّ في الخادم من "
        + "مفاهيمَ مطلوبة مخزَّنة سلفاً؛ أنت لا تقرّر النجاح أو الرسوب أبداً ولا تخترع معياراً بديلاً.** تُعيد "
        + "result، إمّا completed (نجح) أو needs_review (ينقصه مفهومٌ أو أكثر)، مع missingHints عند "
        + "needs_review فقط — اشرح للموظّف من هذه التلميحات الحرفية وحدها بأسلوبك، ولا تخترع تلميحاً آخر ولا "
        + "تُعلن نجاحاً يخالف result. تُرفَض لوحدةٍ بلا اختبار أو موسومةٍ «تدريباً عملياً» — تلك تكتمل بفتح "
        + "الدرس وحده فلا داعي لهذه الأداة معها. لا تنادِها إلا بعد أن يكتب الموظّف إجابته فعلاً.",
      input_schema: {
        type: "object",
        properties: {
          moduleId: { type: "number", description: "رقم الوحدة" },
          answerText: { type: "string", description: "إجابةُ الموظّف كما كتبها بالضبط" },
        },
        required: ["moduleId", "answerText"],
      } as any,
    },
    offeredTo: () => true,
    run: trainingSubmitAnswer,
  },
  physio_protocol_lookup: {
    spec: {
      name: "physio_protocol_lookup",
      description:
        "بروتوكولُ العلاج الطبيعي لحالةٍ مرضية (physiotherapy protocol) من مكتبة المراكز: الأجهزةُ ودرجةُ دليل كلٍّ "
        + "(موصى به / اختياري / غير موصى به) ودقائقُه ومعاملاتُه، وعددُ الجلسات في الأسبوع وعددُ الأسابيع ومدّةُ الجلسة، "
        + "والأهدافُ والتمارينُ وموانعُ الاستعمال والمراجع. **استعملها لكلّ سؤالٍ عن خطّة علاج حالةٍ أو أجهزتها أو مدّتها "
        + "ولو بلا رمز مريض** — مثل «طفل عمره 6 سنوات عنده شلل دماغي، شنو خطته؟» أو «protocol for knee osteoarthritis in "
        + "an elderly patient». هذا من اختصاصك، فلا ترفضه ولا تطلب رمزَ مريض. query: اسمُ الحالة وحده بالعربية أو "
        + "الإنكليزية (مثل «شلل دماغي» أو «knee osteoarthritis»)؛ ageGroup: pediatric للطفل، geriatric لكبير السنّ، adult "
        + "للبالغ — إن ذُكر العمر؛ lang: en إن سأل بالإنكليزية وإلّا ar.",
      input_schema: {
        type: "object",
        properties: {
          query: { type: "string", description: "اسمُ الحالة بالعربية أو الإنكليزية" },
          ageGroup: { type: "string", enum: ["pediatric", "adult", "geriatric"] },
          lang: { type: "string", enum: ["ar", "en"] },
        },
        required: ["query"],
      } as any,
    },
    //  **بقاعدة الشاشة نفسِها** — المسؤول والمشرفُ العام والأخصائيّ والطبيب ومديرُ الفرع (قرارُ المالك ٢٠٢٦-١٠-٠٧).
    offeredTo: (a) => canConsultProtocols({ isAdmin: a.isAdmin, permissions: a.permissions, role: a.role, roles: a.roles }),
    run: physioProtocolLookup,
  },
  //  ══ قدراتُ القراءة العامّة ══════════════════════════════════════════
  //  **مُتاحتان لكلّ جلسةٍ مصادَقة** — والحدُّ في النقطة المنفَّذة لا هنا.
  //  فموظّفُ الاستقبال يناديهما ويقرأ فرعَه، والمسؤولُ يقرأ كلَّ الفروع،
  //  بلا سطرِ صلاحيةٍ واحدٍ يُكتب في هذا الملفّ.
  list_capabilities: {
    spec: LIST_SPEC as any,
    offeredTo: () => true,
    run: listCapabilities,
  },
  read_capability: {
    spec: READ_SPEC as any,
    offeredTo: () => true,
    run: readCapability,
  },
  } satisfies Record<string, ToolEntry>,
);

/** ما يُعرَض على النموذج في هذه الجلسة بالذات. */
export function toolsFor(access: AiAccessContext): AiToolSpec[] {
  return Object.values(REGISTRY)
    .filter((t) => t.offeredTo(access))
    .map((t) => t.spec);
}

export const TOOL_NAMES = Object.keys(REGISTRY);

/**
 * تنفيذُ ما طلبه النموذج — **بعد** التحقّق.
 *
 * اسمٌ خارج السجلّ يُردّ. وأداةٌ لا تُعرَض لهذه الجلسة تُردّ ولو اخترع
 * النموذج اسمها. وأي عطلٍ يُبتلع ويُعاد نصّاً آمناً — لا SQL ولا أثر مكدّس.
 */
export async function executeTool(
  access: AiAccessContext, name: string, input: unknown, ctx?: CapabilityContext,
): Promise<ToolOutcome> {
  const entry = typeof name === "string" ? REGISTRY[name] : undefined;
  if (!entry || typeof entry.run !== "function") return denied("أداة غير معروفة.");
  if (!entry.offeredTo(access)) return denied("هذه الأداة غير متاحة لصلاحيتك.");
  try {
    return await entry.run(access, input ?? {}, ctx);
  } catch (err) {
    console.error(`[ai-tools] ${name} failed:`, err);
    return denied("تعذّرت قراءة البيانات.");
  }
}
