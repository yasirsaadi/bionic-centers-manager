// Manufacturing data layer — all DB access for the prosthetic/medical-support
// module. Enforces the core rules at the query level:
//   - per-EXPERT isolation (expert sees only expert_user_id = his id)
//   - expert-safe patient projection (NO financial fields ever selected)
//   - append-only history & rework (no delete methods exist here)
//   - atomic patient + work-order creation via a real transaction.

import { sortByBranchDisplay } from "@shared/branch_order";
import { addToOpenSummary, emptyOpenSummary } from "@shared/expert_open_orders";
import { notifyOrderAssigned, notifyOrderReassigned, notifyStage, notifyHoldRework, notifyTrialReturn, notifyMoldReturn, notifyDeliveryDateChanged, notifyCancelRequest,
  notifySocketRemakePending, notifySocketRemakeApproved, notifySocketRemakeRejected } from "../staff_telegram/notify";
import { LATE_CAP_HISTORY_LABELS } from "@shared/late_cap";
import { holdAssignmentIfOverCapTx } from "./late_cap";
import { SOCKET_REMAKE_ACTION, isSocketRemakeEligible, socketRemakeStage, type SocketRemakeOrderLike } from "@shared/socket_remake";
import { TRIAL_SOCKET_REASON, canDeliverTrialSocket, isTrialAwaiting, trialCallState, type TrialCallState } from "@shared/trial_socket";
import { baghdadTodayYmd, baghdadMomentOn } from "@shared/visit_date";
import { recordAttendanceVisitTx } from "../visits/attendance";
import { ATTENDANCE_REASONS } from "@shared/attendance";
import { db } from "../db";
import {
  patients, branches, systemUsers, visits, patientCases, costEntries,
  prostheticWorkOrders as WO,
  prostheticWorkHistory as WH,
  prostheticReworkEvents as RW,
  patientDeviceEpisodes as PDE,
  socketRemakeRequests as SRR,
  type InsertPatient, type Patient, type ProstheticWorkOrder,
} from "@shared/schema";
import { and, eq, or, inArray, notInArray, sql, desc, asc } from "drizzle-orm";
import { normalizePhone, DEFAULT_PHONE_COUNTRY } from "@shared/phone";
import { buildPatientSearch, trigramReady } from "../patient_search/sql";
import { activePatientDrizzle, belongsToActivePatientSql } from "../patients/active_patient";
import { branchOrPatientAccessSql } from "../patients/branch_access";
import { recordOrderCreatedEvent, recordStageEvent, recordDeliveryDateEvent, recordTrialSocketEvent } from "./events";
import { activeExamSql } from "../medical/active_exam";
import {
  orderDeviceSpecs, deviceSpecsFromPrescription, hasAnySpec, type OrderDeviceSpecs,
} from "../medical/episode_prescription";
import {
  syncEpisodeToOrderTerminalState, restoreEpisodeForReopenedOrder, lockCaseAndReadOpenEpisode,
  isDeviceServiceType, DeviceEpisodeError, resolveDeviceTargetTx,
} from "../device_episodes/store";
import { parseComponent, componentLabel, normalizeExtraComponents } from "@shared/prosthetic_parts";
import { hasRole } from "@shared/user_roles";
import { prostheticTypeText } from "@shared/limb_specs";
import { mergeDeviceSpecs } from "@shared/device_specs";

// Thrown when a maintenance order can't be opened because the patient still has
// an open (non-completed, non-cancelled) order. The route maps it to 409.
export class ActiveOrderError extends Error {
  constructor() { super("active order exists"); this.name = "ActiveOrderError"; }
}

/**
 * هل يوجد أمرُ **بناءٍ أوليّ** مفتوح يزاحم هذا الأمر؟
 *
 * ══ والصيانةُ خرجت من هذا السؤال كلّياً (ترحيل ٠٨٢) ══════════════════════
 * كان الحارسُ يسأل عن الغرضين معاً: بناءٌ أوليٌّ يزاحم مثيلَه، **وصيانةٌ
 * تزاحم صيانةً أخرى لنفس الجهاز**. وقرارُ المالك رفع الثاني بالكامل: أيُّ
 * عددٍ من أوامر الصيانة المتزامنة — **حتى لنفس الجهاز ونفس القطعة ونفس
 * الخبير**. فلم يبقَ للصيانة فرعٌ هنا، **ولا نوعٌ يقبلها التوقيع**: فرعٌ
 * ميّتٌ يبقى مكتوباً تعود به القاعدةُ يوماً بنداءٍ واحدٍ بالسهو.
 *
 * فالمزاحمةُ الباقية اثنتان لا أكثر، وكلتاهما بناءٌ أوليّ:
 *   - بناءٌ أوليٌّ **بحلقةٍ محدَّدة الهوية** يزاحم مثيلَه لتلك الحلقة بعينها.
 *   - وبناءٌ أوليٌّ **بلا حلقة** يزاحم مثيلَه لنفس (المريض، الخدمة)، إذ لا
 *     هويّةَ تفرّق بين بناءين لا حلقةَ لهما.
 *
 * والفهرسان `uq_pwo_one_open_build_per_episode` و`uq_pwo_one_open_legacy_build`
 * (ترحيل ٠٧٣) يحرسان الشرطين نفسيهما في القاعدة — فهذا الفحصُ يعطي الرسالةَ
 * والقاعدةُ تعطي الضمان. وفهرسا الصيانة رُفعا في ٠٨٢، فلا ضمانَ في القاعدة
 * يناقض هذا الانفتاح ولا حارسَ هنا يناقض تلك الفهارس.
 */
export async function hasOpenOrder(params: {
  patientId: number;
  serviceType: string;
  /** **البناءُ الأوليُّ وحده** — الصيانةُ بلا حدٍّ منذ ترحيل ٠٨٢. */
  purpose: "initial_build";
  /** الحلقةُ المقصودة. `null`/غياب = بناءٌ بلا هويّة (صفٌّ تاريخيّ أو مسارٌ قديم). */
  deviceEpisodeId?: number | null;
}): Promise<boolean> {
  const rows = await db.execute<{ id: number }>(sql`
    SELECT id FROM prosthetic_work_orders
     WHERE status NOT IN ('completed', 'cancelled')
       AND ${buildCompetitionFilter(params)}
     LIMIT 1
  `);
  return (rows.rows ?? []).length > 0;
}

/**
 * شرط المزاحمة — مشترَك بين الفحص المسبق والحارس داخل المعاملة.
 *
 * ══ الفرعان متناظران الآن (ترحيل ٠٧٣) ═══════════════════════════════════
 * **بناءٌ أوليٌّ بحلقةٍ محدَّدة الهوية ⟶ الحلقةُ نفسُها فقط تُزاحمه** — تماماً
 * كالصيانة. مريضٌ يملك بناءً أوّلياً مفتوحاً لحلقةٍ (جهازٍ) ثمّ يفتح عمليةً
 * **مستقلّة** لحلقةٍ أخرى (قرارُ المالك: أيّ عددٍ من العمليات المتوازية)
 * لم يعد يُرفَض — المزاحمةُ الحقيقية الوحيدة أمرا عملٍ لنفس الحلقة بعينها.
 * **وغيابُ الهويّة يبقى على القاعدة القديمة بحرفها**: صفوفٌ تاريخية أو
 * مسارٌ لا يحمل حلقة (`createWorkOrderForExisting` حين لا حلقةَ حيّة) —
 * لا هويّةَ جهازٍ تُميّز بينها، فتبقى المزاحمةُ بـ(مريض، خدمة) فقط.
 *
 * ══ **ولا فرعَ للصيانة هنا** (ترحيل ٠٨٢) ═════════════════════════════════
 * الصيانةُ لا تُزاحم صيانةً أبداً بعد اليوم، فلا شرطَ يُبنى لها هنا ولا
 * نوعٌ يقبلها توقيعُ الدالّة — والشرطان أدناه بناءٌ أوليٌّ بحرفهما كما كانا.
 */
function buildCompetitionFilter(params: {
  patientId: number;
  serviceType: string;
  purpose: "initial_build";
  deviceEpisodeId?: number | null;
}) {
  if (params.deviceEpisodeId != null) {
    return sql`purpose = 'initial_build' AND device_episode_id = ${params.deviceEpisodeId}`;
  }
  return sql`patient_id = ${params.patientId}
    AND service_type = ${params.serviceType}
    AND COALESCE(purpose, 'initial_build') = 'initial_build'
    AND device_episode_id IS NULL`;
}

/**
 * **هل لهذا المريض جهازٌ سابق من هذه الخدمة؟**
 *
 * ══ لماذا يلزم ═════════════════════════════════════════════════════════
 * اختصارُ «بدء التصنيع وإسناد خبير» موروثٌ لمريضٍ سُجِّل **للمعاينة فقط**:
 * بلا كلفةٍ ولا خبيرٍ ولا أمر — ثم قرّر الشراء. وحارسُه كان «لا أمرَ نشط»،
 * فمتى اكتمل أمرُه الأول صار «غيرَ نشط» **فعاد الاختصارُ يظهر** — يبدأ
 * جهازاً ثانياً بلا حلقةٍ ولا معاينةٍ جديدة ولا سعر.
 *
 * ══ وما يُعَدّ «جهازاً سابقاً» ═════════════════════════════════════════
 * أيُّ أمرِ بناءٍ سابق **مهما كانت حالته** — مكتملاً أو ملغى أو نشطاً —
 * أو أيُّ حلقةِ جهاز. فحتى الملغى يعني أن الملفّ عرف هذا الباب مرّة،
 * والعائدُ بعده يمرّ بالمسار الكامل لا بالاختصار.
 *
 * **ولا يُقرأ منه شيءٌ للحذف**: هذا سؤالُ بابٍ لا حكمٌ على تاريخ. الأمرُ
 * المكتمل وخبيرُه يبقيان معروضين كما هما.
 */
export async function hasPriorDevice(params: {
  patientId: number; serviceType: string;
}): Promise<boolean> {
  const orders = await db.execute<{ id: number }>(sql`
    SELECT id FROM prosthetic_work_orders
     WHERE patient_id = ${params.patientId}
       AND service_type = ${params.serviceType}
       AND purpose = 'initial_build'
     LIMIT 1
  `);
  if ((orders.rows ?? []).length > 0) return true;
  const eps = await db.execute<{ id: number }>(sql`
    SELECT e.id FROM patient_device_episodes e
      JOIN patient_cases pc ON pc.id = e.case_id AND pc.patient_id = e.patient_id
     WHERE e.patient_id = ${params.patientId}
       AND pc.case_type = ${params.serviceType}
     LIMIT 1
  `);
  return (eps.rows ?? []).length > 0;
}

/**
 * **جهازٌ أوّل اكتمل** لهذا (المريض، الخدمة) — البند ٩ من §4.ar.
 *
 * أضيقُ من `hasPriorDevice` عمداً («قلّل القيود»): الأمرُ **الملغى** لا
 * يُحسب — إلغاءُ أمرٍ لخطأٍ في الخبير لا يجعل المريضَ «صاحبَ جهازٍ سابق».
 * والحلقةُ **المسلَّمة** تُحسب ولو لم يبقَ أمرٌ مكتمل يشهد لها.
 */
export async function hasCompletedPriorBuild(params: {
  patientId: number; serviceType: string;
}): Promise<boolean> {
  const rows = await db.execute<{ id: number }>(sql`
    SELECT id FROM prosthetic_work_orders
     WHERE patient_id = ${params.patientId}
       AND service_type = ${params.serviceType}
       AND purpose = 'initial_build'
       AND status = 'completed'
    UNION ALL
    SELECT e.id FROM patient_device_episodes e
      JOIN patient_cases pc ON pc.id = e.case_id AND pc.patient_id = e.patient_id
     WHERE e.patient_id = ${params.patientId}
       AND pc.case_type = ${params.serviceType}
       AND e.status = 'delivered'
     LIMIT 1
  `);
  return (rows.rows ?? []).length > 0;
}

/** نفس الشرط، داخل معاملة المُستدعي. */
export async function hasOpenOrderTx(
  tx: { execute: (q: any) => Promise<any> },
  params: {
    patientId: number; serviceType: string;
    purpose: "initial_build"; deviceEpisodeId?: number | null;
  },
): Promise<boolean> {
  const rows = await tx.execute(sql`
    SELECT id FROM prosthetic_work_orders
     WHERE status NOT IN ('completed', 'cancelled')
       AND ${buildCompetitionFilter(params)}
     LIMIT 1
  `);
  return (rows.rows ?? []).length > 0;
}
import {
  FIRST_STAGE, MAINTENANCE_DONE_STAGES, REWORK_TYPE, stagesForOrder,
  currentStageEnteredAt, parseDeliveryDateNote,
  deliveryDateSetNote, deliveryDateChangeNote, latenessOf,
  isHoldStatus, writtenHoldExcuse,
  type StageHistoryRow,
  ASSIGNMENT_DATE_ACTION, assignmentDateError, assignmentDateNote, baghdadDay, reopenAssignmentDayError,
  MOLD_RETURN_ACTION, isMoldReturnEligible, moldReturnNote,
} from "@shared/manufacturing";

export const EXPERT_ROLE = "prosthetics_expert";

// أول مرحلة في مسار الأمر. البناء الأولي يبدأ من المراحل الست الجديدة،
// والصيانة تبقى على دورتها القصيرة كما هي (لم تُبسَّط في هذه المهمة).
function firstStageFor(serviceType: string, purpose?: string | null): string {
  return stagesForOrder(serviceType, purpose)[0];
}

// Display name of the expert an order is being assigned to — recorded inside
// the creation history note so the FIRST assignee stays on the permanent
// record even after later reassignments.
async function expertNameOf(tx: any, expertUserId: number): Promise<string> {
  const [u] = await tx.select({ displayName: systemUsers.displayName })
    .from(systemUsers).where(eq(systemUsers.id, expertUserId));
  return u?.displayName ?? `#${expertUserId}`;
}


// ---- experts roster (data-driven; never hardcoded) ---------------------------

export interface ExpertOption { id: number; displayName: string; }

// Active experts allowed to work in `branchId`: role = prosthetics_expert AND
// active AND (branchIds jsonb contains the branch OR primary branchId matches).
export async function getExpertsForBranch(branchId: number): Promise<ExpertOption[]> {
  const rows = await db
    .select({ id: systemUsers.id, displayName: systemUsers.displayName })
    .from(systemUsers)
    .where(
      and(
        // A pure expert OR anyone carrying the expert capability flag
        // (e.g. an accountant / branch-manager who also does mold work).
        //  ومَن «خبير» دورٌ إضافيّ له (ترحيل ١٠٥، §4.ch).
        or(eq(systemUsers.role, EXPERT_ROLE), sql`${systemUsers.extraRoles} @> ${JSON.stringify([EXPERT_ROLE])}::jsonb`, eq(systemUsers.canWorkAsExpert, true)),
        eq(systemUsers.isActive, true),
        or(
          sql`${systemUsers.branchIds} @> ${JSON.stringify([branchId])}::jsonb`,
          eq(systemUsers.branchId, branchId),
        ),
      ),
    )
    .orderBy(asc(systemUsers.displayName));
  return rows;
}

// Server-side validation that an expert may be assigned to a branch. Returns
// the reason on failure so the route can 400/403 accurately.
export async function validateExpertForBranch(
  expertUserId: number,
  branchId: number,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  return await validateExpertForBranchTx(db, expertUserId, branchId);
}

/**
 * **النسخةُ التي تقرأ داخل معاملة المُستدعي** — والقاعدةُ واحدة لا اثنتان.
 *
 * اعتمادُ مبلغٍ معلَّق (٠٦٧) قد يقع بعد يومٍ من إرساله: يُوقَف الخبيرُ أو
 * يُنقَل بين اللحظتين. فيُعاد التحقّق **تحت القفل قبل قيد الدينار** — ولو
 * قرأنا من خارج المعاملة لقرأنا لقطةً قد تشيخ قبل أن نكتب.
 *
 * والمنطقُ حرفٌ واحد لا يتكرّر: `validateExpertForBranch` تنادِيها بالاتصال
 * العامّ، وهذه بمعاملةٍ مفتوحة.
 */
export async function validateExpertForBranchTx(
  tx: any,
  expertUserId: number,
  branchId: number,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const [u] = await tx.select().from(systemUsers).where(eq(systemUsers.id, expertUserId));
  if (!u) return { ok: false, reason: "الخبير غير موجود" };
  if (!u.isActive) return { ok: false, reason: "حساب الخبير غير فعّال" };
  // Pure expert OR a user carrying the expert capability flag.
  if (!hasRole(u, EXPERT_ROLE) && !u.canWorkAsExpert) return { ok: false, reason: "المستخدم ليس خبير أطراف" };
  const branchIds = Array.isArray(u.branchIds) ? (u.branchIds as number[]) : [];
  const allowed = branchIds.includes(branchId) || u.branchId === branchId;
  if (!allowed) return { ok: false, reason: "الخبير غير مسموح له بالعمل في هذا الفرع" };
  return { ok: true };
}

// ---- expert-safe patient projection (financial fields NEVER selected) --------

export const expertPatientColumns = {
  id: patients.id,
  name: patients.name,
  age: patients.age,
  weight: patients.weight,
  height: patients.height,
  injuryDate: patients.injuryDate,
  injuryCause: patients.injuryCause,
  medicalCondition: patients.medicalCondition,
  amputationSite: patients.amputationSite,
  prostheticType: patients.prostheticType,
  supportType: patients.supportType,
  injurySide: patients.injurySide,
  patientClassification: patients.patientClassification,
} as const;

// ---- backdating helper (mirrors storage.createPatient behaviour) -------------

function resolveCreatedAt(registrationDate?: string | null): Date | undefined {
  if (!registrationDate) return undefined;
  const baghdadOffset = 3 * 60 * 60 * 1000;
  const nowBaghdad = new Date(Date.now() + baghdadOffset);
  const todayBaghdad = nowBaghdad.toISOString().split("T")[0];
  if (registrationDate === todayBaghdad) return undefined; // let defaultNow() handle it
  const [year, month, day] = registrationDate.split("-").map(Number);
  const backdated = new Date(Date.UTC(
    year, month - 1, day,
    nowBaghdad.getUTCHours(), nowBaghdad.getUTCMinutes(), nowBaghdad.getUTCSeconds(),
  ));
  return new Date(backdated.getTime() - baghdadOffset);
}

// ---- atomic patient + work-order creation ------------------------------------

export interface NewWorkOrderParams {
  serviceType: string;
  expertUserId: number;
  expectedDeliveryDate?: string | null;
  assignedBy: number | null;
}

// Creates the patient AND its first work order AND the first history row in a
// single transaction. If the work order fails, the patient insert rolls back.
export async function createPatientWithWorkOrder(
  insertPatient: InsertPatient,
  wo: NewWorkOrderParams,
): Promise<{ patient: Patient; workOrder: ProstheticWorkOrder }> {
  const { registrationDate, ...patientData } = insertPatient as InsertPatient & { registrationDate?: string | null };
  const values: any = { ...patientData };
  const createdAt = resolveCreatedAt(registrationDate);
  if (createdAt) values.createdAt = createdAt;
  // This is the SECOND path that inserts a patient row (storage.createPatient
  // is the first). No live caller reaches it today, but leaving it un-normalized
  // would mean the moment one does, it writes a patient whose phone_e164 is
  // silently absent — invisible to duplicate detection and to the review list.
  {
    const n = normalizePhone(values.phone, values.phoneCountry || DEFAULT_PHONE_COUNTRY);
    values.phone = n.raw || null;
    values.phoneE164 = n.e164;
    values.phoneCountry = n.country;
    values.phoneStatus = n.status;
  }

  return await db.transaction(async (tx) => {
    const [patient] = await tx.insert(patients).values(values).returning();
    const [workOrder] = await tx.insert(WO).values({
      patientId: patient.id,
      branchId: patient.branchId,
      expertUserId: wo.expertUserId,
      serviceType: wo.serviceType,
      status: "active",
      currentStage: FIRST_STAGE,
      expectedDeliveryDate: wo.expectedDeliveryDate ?? null,
      assignedBy: wo.assignedBy,
    }).returning();
    const [created] = await tx.insert(WH).values({
      workOrderId: workOrder.id,
      actionType: "created",
      fromStage: null,
      toStage: FIRST_STAGE,
      notes: `إنشاء أمر التصنيع وإسناده للخبير ${await expertNameOf(tx, wo.expertUserId)}`,
      performedBy: wo.assignedBy,
    }).returning({ id: WH.id });
    await recordOrderCreatedEvent(tx, {
      order: workOrder, stage: FIRST_STAGE, historyId: created.id,
    });
    //  §4.jt — خبيرٌ فوق حدّ المتأخرين ⟵ الأمرُ ينتظر اعتمادَ المالك.
    await holdAssignmentIfOverCapTx(tx, { orderId: workOrder.id, expertUserId: wo.expertUserId, previousExpertUserId: null, actorUserId: wo.assignedBy });
    return { patient, workOrder };
  });
}

// Work order for a patient who already exists (admin / branch manager).
export async function createWorkOrderForExisting(params: {
  patientId: number;
  branchId: number;
  serviceType: string;
  expertUserId: number;
  expectedDeliveryDate?: string | null;
  assignedBy: number | null;
  purpose?: string;
}): Promise<ProstheticWorkOrder> {
  const purpose = params.purpose === "maintenance" ? "maintenance" : "initial_build";
  return await db.transaction(async (tx) => {
    // In-tx per-service guard (backed by the partial unique index) — the
    // route's pre-check alone was a check-then-act race.
    // **والبناءُ الأوليُّ وحده يُحرَس** (ترحيل ٠٨٢): الصيانةُ لا تُزاحم صيانةً
    // أخرى بعد اليوم، فأيُّ عددٍ منها مفتوحٌ معاً مشروع — حتى لنفس الجهاز
    // ونفس القطعة ونفس الخبير. (وهذه النقطة تنشئ أمراً بلا هويّةِ حلقة،
    // فيُقاس بناؤها على مثيله غير المُسنَد كما كان بحرفه.)
    if (purpose === "initial_build" && await hasOpenOrderTx(tx, {
      patientId: params.patientId, serviceType: params.serviceType,
      purpose: "initial_build", deviceEpisodeId: null,
    })) throw new ActiveOrderError();

    // **ولا بناءٌ أوليّ يتيم.** فحص النقطة وحده check-then-act: بينه وبين
    // هنا قد تُفتح حلقة، فيُولَد أمرٌ بلا هوية وتبقى حلقةٌ مفتوحة بلا أمر.
    // القفل على صفّ الخيط — نقطة القفل نفسها التي يستعملها
    // `startDeviceEpisode` — يجعل الطريقين متسلسلين: إمّا يسبق الأمر
    // الحلقةَ فيمرّ، وإمّا تسبق الحلقةُ فتمنعه. ولا حالة نصفية.
    // والصيانة خارج هذا كلّه: جهازها قائم ولا تفتح حلقة.
    if (purpose === "initial_build" && isDeviceServiceType(params.serviceType)) {
      const { episode } = await lockCaseAndReadOpenEpisode(tx, {
        patientId: params.patientId, serviceType: params.serviceType,
      });
      if (episode) {
        throw new DeviceEpisodeError(
          "لدى المريض طلب جهاز جديد قيد الإجراء — أكمِله عبر «إتمام البيع» بعد المعاينة", 409,
        );
      }
    }

    const [workOrder] = await tx.insert(WO).values({
      patientId: params.patientId,
      branchId: params.branchId,
      expertUserId: params.expertUserId,
      serviceType: params.serviceType,
      purpose,
      status: "active",
      currentStage: firstStageFor(params.serviceType, purpose),
      expectedDeliveryDate: params.expectedDeliveryDate ?? null,
      assignedBy: params.assignedBy,
    }).returning();
    const [created] = await tx.insert(WH).values({
      workOrderId: workOrder.id,
      actionType: "created",
      fromStage: null,
      toStage: firstStageFor(params.serviceType, purpose),
      notes: `${purpose === "maintenance" ? "إنشاء أمر صيانة لمريض موجود" : "إنشاء أمر تصنيع لمريض موجود"} — الخبير المسؤول: ${await expertNameOf(tx, params.expertUserId)}`,
      performedBy: params.assignedBy,
    }).returning({ id: WH.id });
    // الصيانة تُصفّى داخل الجسر بحسب `purpose` — لا شرط مكرَّر هنا.
    await recordOrderCreatedEvent(tx, {
      order: workOrder, stage: firstStageFor(params.serviceType, purpose),
      historyId: created.id,
    });
    //  §4.jt — قبل التنبيه: الأمرُ المحجوز (خبيرٌ فوق حدّ المتأخرين) لا يُنبِّه خبيرَه.
    await holdAssignmentIfOverCapTx(tx, { orderId: workOrder.id, expertUserId: params.expertUserId, previousExpertUserId: null, actorUserId: params.assignedBy });
    await notifyOrderAssigned(tx as any, {
      orderId: workOrder.id, patientId: params.patientId, branchId: params.branchId, expertUserId: params.expertUserId,
      purpose, serviceType: params.serviceType, actorUserId: params.assignedBy,
    });
    return workOrder;
  });
}

// Maintenance from the "new visit" flow: create the maintenance work order AND
// the visit row in ONE transaction — so a returning patient's صيانة is either
// fully recorded (order + visit) or not at all. This removes the two-call race
// that could orphan an order (with no visit) and then wedge retries via the
// one-active-order 409 guard. The active-order check runs inside the same tx.
export async function createMaintenanceOrderWithVisit(params: {
  patientId: number;
  branchId: number;
  serviceType: string;
  expertUserId: number;
  // Optional now: the expert commits to the delivery date at the mold stage,
  // same as initial builds — reception no longer invents one.
  expectedDeliveryDate: string | null;
  assignedBy: number | null;
  visitNotes: string;
  visitDate: Date;
  // أجور الصيانة. The amount is the staff's call — zero or otherwise, no
  // warranty assumption. When > 0 it is booked the same way a
  // confirmed device price is: onto the device case's cost AND onto
  // patients.total_cost, so it reaches totalRevenue, the section split, and
  // the patient's remaining — and payments are then collected as usual.
  cost: number;
  /**
   * الجهاز المقصود بالصيانة. `null` = جهازٌ قديم غير مسجَّل — وهو قرارُ
   * موظّفٍ صريح لا افتراضٌ من الخادم. يُتحقَّق منه هنا داخل المعاملة مهما
   * فحصته النقطة، فالمعرّف لا يُوثَق به قادماً من العميل.
   */
  deviceEpisodeId?: number | null;
  /** إقرارٌ صريح بأن الجهاز المُصان قديمٌ غير مسجَّل. */
  legacyUnrecordedDevice?: boolean;
  /**
   * **منشأُ الجهاز المُصان** (ترحيل ٠٦٧) — يُحفَظ على الأمر نفسِه.
   *
   * ثلاثُ حقائق لا اثنتان: `registered` له حلقتُه · `center_unrecorded`
   * **صنعناه نحن** قبل النظام · `external` صُنع خارج المركز. ووسمُ الثاني
   * بالثالث يصف عملَنا بأنه عملُ غيرنا في كلّ تقريرِ ضمانٍ لاحق.
   *
   * و`undefined` تعني «لم يُسأل» — فيبقى العمودُ فارغاً صادقاً، ولا يُخمَّن.
   */
  deviceOrigin?: string | null;
  /**
   * **«بلا أجر» واقعةٌ تُحفَظ** (ترحيل ٠٦٧) — لا غيابُ صفّ معلَّق.
   *
   * `undefined` للصيانة كاملةِ الأجر بنقطتها القائمة: ليست من هذا المسار،
   * فيبقى العمودُ `NULL` صادقاً ولا يُكتب عليها معنىً لم يُسأل عنه.
   */
  noExamNoCharge?: boolean;
  /**
   * **الشروطُ التجاريةُ المُهيكَلة** (ترحيل ٠٦٩، المرحلة الثالثة) — للصيانة
   * المبسّطة وحدها. `undefined`/`null` لكلّ نداءٍ آخر (اعتمادُ الخصم
   * الموروث عبر `server/discounts/store.ts`، أو صيانةٌ لا تحمل هذا الشكل)،
   * فتبقى الأعمدةُ الثلاثة `NULL` — صدقٌ لا نقص.
   *
   * `finalPrice` **لا يُقرأ من هنا** — هو `params.cost` نفسُه، فلا مصدرَ
   * حقيقةٍ ثانٍ للرقم الذي يقيّده `postMaintenanceFee` أدناه.
   */
  commercialTerms?: { originalPrice: number; kind: "normal" | "discount" | "free" } | null;
  /**
   * **صيانةٌ ضمن الضمان** (ترحيل ٠٨٣) — علمٌ صريحٌ يُحفَظ على الأمر نفسِه،
   * **لا يُستنتَج من `kind === "free"`**: المجّانيُّ العاديُّ تبرّعٌ يُقرَّر
   * اليوم، والضمانُ التزامٌ سبق أن قُطع — وهما صفٌّ واحد بلا هذا العمود.
   *
   * `undefined` = **لم يُسأل** فيبقى `NULL` صادقاً (اعتمادُ الخصم الموروث
   * عبر `server/discounts/store.ts`، وكلُّ نداءٍ لا يعرف هذا السؤال). ولا
   * قيمةَ افتراضية تكتب معنىً على أمرٍ لم يُسأل عنه أحد.
   *
   * **والأجرُ صفرٌ حتماً حين يكون `true`** — يفرضه `maintenance_warranty_
   * shape_check` في القاعدة، ويشتقّه `deriveMaintenanceTerms` قبل الوصول.
   */
  underWarranty?: boolean | null;
  /** **«متابعة» لا صيانة** (ترحيل ٠٩٦): بلا أرقامٍ (`commercialTerms` غائبة)، والزيارةُ «متابعة لدى الخبير». */
  isFollowup?: boolean;
  /**
   * **الجزءُ المُصان** (ترحيل ٠٦٠) — إلزاميٌّ للأطراف الصناعية.
   *
   * كانت الصيانة تُفتَح بلا أن يُقال أيُّ جزءٍ يُصان، فيصل الخبيرَ أمرٌ عليه
   * أن يسأل عنه — ويبقى السجلُّ عاجزاً عن الجواب: كم ركبةً صُلّحت هذا العام.
   * ويُطلَب **حتى للجهاز القديم غير المسجَّل**: الجهازُ مجهولٌ والجزءُ ليس كذلك.
   */
  maintenanceComponent?: string | null;
  /**
   * **معاملةُ المُستدعي** — يمرّرها اعتمادُ الخصم فيصير الحسمُ والتنفيذ
   * والختم معاملةً واحدة: تنجح معاً أو تسقط معاً. ومَن لا يمرّر شيئاً يفتح
   * معاملته كما كان — نفسُ نمط `assignManufacturing` منذ ٠٥٣.
   */
  tx?: any;
}): Promise<ProstheticWorkOrder & {
  /**
   * **معرّفُ الزيارة المُنشأة معه** (المرحلة الخامسة — «المبلغ المدفوع
   * الآن») — لا يكتبه هذا الملفّ لأيّ غرضٍ آخر؛ المستدعي (`createMaintenance
   * Operation`) يستعمله وحده ليربط دفعةَ القبض الفوريّة **بهذه الزيارة
   * بعينها**، نفسَ نمط `payments.visit_id` القائم منذ ترحيل ٠٣٨. حقلٌ
   * إضافيٌّ صرفٌ على الشكل القديم — لا مستدعٍ سابقاً (`server/discounts/
   * store.ts`) يتأثّر بحرف.
   */
  visitId: number;
}> {
  const body = async (tx: any) => {
    // **الهوية تُحسم هنا، لا في النقطة.** ما تقرؤه النقطة للعرض قد يشيخ:
    // جهازٌ يُسلَّم بين قراءتها وكتابتنا يصير محلّاً للصيانة، فقرارُ «لا
    // أجهزة مسجَّلة ⟶ صيانةٌ بلا هوية» المبنيّ على لقطةٍ بائتة يُنتج
    // الصفَّ الملتبس نفسه. والقفل على صفّ الخيط يجعل الترتيب صريحاً.
    //  **الجزءُ يُتحقَّق منه هنا** — داخل المعاملة كالهوية، ومهما فحصته
    //  النقطة: ما يصل من العميل لا يُوثَق به. والأطرافُ وحدها لها أجزاء.
    const parsedComponent = parseComponent(params.maintenanceComponent);
    if (!parsedComponent.ok) throw new DeviceEpisodeError(parsedComponent.error!, 400);
    if (params.serviceType === "prosthetic" && !parsedComponent.value) {
      throw new DeviceEpisodeError("حدّد الجزء المراد صيانته", 400);
    }
    const component = params.serviceType === "prosthetic" ? parsedComponent.value : null;

    const targetEpisodeId = isDeviceServiceType(params.serviceType)
      ? await resolveDeviceTargetTx(tx, {
          patientId: params.patientId,
          serviceType: params.serviceType,
          requestedEpisodeId: params.deviceEpisodeId,
          explicitLegacy: params.legacyUnrecordedDevice === true,
          //  الصيانة لجهازٍ **مسلَّم** وحده: ما لم يُسلَّم بعد ليس جهازاً يُصان.
          eligibleStatuses: ["delivered"],
          chooseMessage: "حدّد الجهاز المراد صيانته — أو اختر «جهاز قديم غير مسجَّل»",
        })
      : null;

    //  ══ **ولا حدَّ على عدد أوامر الصيانة المتزامنة** (ترحيل ٠٨٢) ══════════
    //  قرارُ المالك: أيُّ عددٍ من أوامر الصيانة مفتوحةٌ معاً — **حتى لنفس
    //  الجهاز ونفس القطعة ونفس الخبير**. مريضٌ يكسر قالبَه مرّتين في أسبوع،
    //  أو يُصلَح جزءان من طرفه بأمرين منفصلين، عملان حقيقيّان لكلٍّ منهما
    //  أمرُه وزيارتُه وأجرُه — ومنعُ الثاني كان يجبر الاستقبال على تأجيل
    //  عملٍ وقع فعلاً أو حشرِه في أمرٍ لا يخصّه.
    //
    //  فحُذف الحارسُ من هنا، ورُفع فهرساه من القاعدة معه
    //  (`uq_pwo_one_open_maint_per_episode` / `uq_pwo_one_open_legacy_maint`)
    //  — فلا حارسٌ بلا ضمان، ولا ضمانٌ بلا حارس.
    //
    //  **وبناءُ الجهاز الأوّليّ لم يُمَسّ بحرف**:
    //  `uq_pwo_one_open_build_per_episode` و`uq_pwo_one_open_legacy_build`
    //  قائمان كما هما، وحارسُهما في `createWorkOrderForExisting` كما كان.

    const [workOrder] = await tx.insert(WO).values({
      patientId: params.patientId,
      branchId: params.branchId,
      expertUserId: params.expertUserId,
      serviceType: params.serviceType,
      purpose: "maintenance",
      status: "active",
      currentStage: firstStageFor(params.serviceType, "maintenance"),
      expectedDeliveryDate: params.expectedDeliveryDate ?? null,
      assignedBy: params.assignedBy,
      deviceEpisodeId: targetEpisodeId,
      maintenanceComponent: component,
      //  **الواقعةُ على السجلّ التشغيليّ** — فتبقى ولو كانت الخدمةُ بلا أجر.
      deviceOrigin: params.deviceOrigin ?? null,
      noExamNoCharge: params.noExamNoCharge ?? null,
      //  **الشروطُ التجاريةُ المُهيكَلة** (ترحيل ٠٦٩) — `finalPrice` هو
      //  `params.cost` نفسُه، فلا رقمَ ثانياً يُخترَع أو ينحرف عنه.
      maintenanceOriginalPrice: params.commercialTerms?.originalPrice ?? null,
      maintenanceFinalPrice: params.commercialTerms ? params.cost : null,
      maintenancePriceKind: params.commercialTerms?.kind ?? null,
      //  **وعلمُ الضمان** (ترحيل ٠٨٣) — `undefined` تبقى `NULL`: لم يُسأل.
      maintenanceUnderWarranty: params.underWarranty ?? null,
      maintenanceIsFollowup: params.isFollowup === true,
    }).returning();
    const opWord = params.isFollowup ? "متابعة" : "صيانة";
    await tx.insert(WH).values({
      workOrderId: workOrder.id,
      actionType: "created",
      fromStage: null,
      toStage: firstStageFor(params.serviceType, "maintenance"),
      notes: `إنشاء أمر ${opWord}${component ? ` — ${componentLabel(component)}` : ""}`
        + ` لمريض موجود — الخبير المسؤول: ${await expertNameOf(tx, params.expertUserId)}`,
      performedBy: params.assignedBy,
    });
    //  §4.jt — خبيرٌ فوق حدّ المتأخرين ⟵ الأمرُ ينتظر المالك، ولا تنبيهَ قبله.
    await holdAssignmentIfOverCapTx(tx, { orderId: workOrder.id, expertUserId: params.expertUserId, previousExpertUserId: null, actorUserId: params.assignedBy });
    //  **تنبيهُ الخبير** (§4.by) — أمرُ صيانةٍ أُسند إليه.
    await notifyOrderAssigned(tx as any, {
      orderId: workOrder.id, patientId: params.patientId, branchId: params.branchId, expertUserId: params.expertUserId,
      purpose: "maintenance", serviceType: params.serviceType, actorUserId: params.assignedBy,
      kindLabel: params.isFollowup ? "متابعة" : undefined,
    });
    // Attribute the visit to the matching case so it shows in the patient's
    // per-case tabs (case-filtered views hide caseId-null rows by default).
    //  والنوعُ صريحٌ لأن `tx` صارت مفتوحةً لتقبل معاملةَ المُستدعي.
    const caseRows: { id: number; caseType: string }[] = await tx
      .select({ id: patientCases.id, caseType: patientCases.caseType })
      .from(patientCases).where(eq(patientCases.patientId, params.patientId));
    const caseId = caseRows.find((c) => c.caseType === params.serviceType)?.id
      ?? caseRows.find((c) => c.caseType === "physiotherapy")?.id
      ?? caseRows[0]?.id ?? null;
    const [visit] = await tx.insert(visits).values({
      patientId: params.patientId,
      branchId: params.branchId,
      visitDate: params.visitDate,
      //  **السببُ عنوانُ السطر** في سجلّ الزيارات (§4.aw).
      details: params.isFollowup ? ATTENDANCE_REASONS.expertFollowup : ATTENDANCE_REASONS.maintenance,
      // Deliberately NOT the "تكلفة:" marker format — syncPatientCases parses
      // that marker to reallocate base costs, and maintenance fees are booked
      // directly below, not via markers.
      //  **والجزءُ في نصّ الزيارة أيضاً** — يقرؤه مَن يفتح سجلّ الزيارات
      //  بلا أن يفتح الأمر. والعمودُ المنظَّم يبقى هو المصدر لا هذا النصّ.
      //
      //  **وملاحظةُ الموظّف تبقى كما كتبها**: الجزءُ يُضاف إليها ولا يحلّ
      //  محلّها — «صيانة الطرف القديم» معلومةٌ لا يملكها النظام.
      notes: [component ? `${opWord} ${componentLabel(component)}` : null,
        params.visitNotes,
        params.cost > 0 ? `أجور الصيانة: ${params.cost.toLocaleString("en-US")} د.ع` : ""]
        .filter(Boolean).join(" — "),
      treatmentType: null,
      caseId,
      deviceEpisodeId: targetEpisodeId,
      createdBy: params.assignedBy,
    }).returning({ id: visits.id });

    if (params.cost > 0) {
      await postMaintenanceFee(tx, {
        patientId: params.patientId, branchId: params.branchId,
        serviceType: params.serviceType, cost: params.cost,
        deviceEpisodeId: targetEpisodeId,
        //  **قيدُ الكلفة بتاريخ الصيانة** — صيانةٌ حدثت الأحد وسُجّلت الثلاثاء كلفتُها كلفةُ الأحد.
        at: params.visitDate,
      });
    }
    return { ...workOrder, visitId: visit.id };
  };
  return params.tx ? await body(params.tx) : await db.transaction(body);
}

/**
 * **قيدُ أجور الصيانة — الكتابةُ الواحدة** (استُخرجت في المرحلة الثالثة).
 *
 * كلفةُ حالة الجهاز (`manual` فتبقى الأتمتةُ بعيدة) + `patients.total_cost`
 * الذي يجمعه `totalRevenue` + سطرٌ واحد في دفتر الكلف. وهي نفسُ الكتابة
 * المزدوجة التي يؤدّيها تأكيدُ «تخصيص».
 *
 * ══ ولماذا صارت دالّةً مستقلّة ═══════════════════════════════════════════
 * مسارُ «بلا معاينة» (المرحلة الثالثة) يفصل **العملَ التشغيليّ** عن **دخول
 * المال**: الصيانةُ تُفتَح ويعمل الخبير، ويبقى المبلغُ معلّقاً حتى يعتمده
 * طبيب. فلو نُسخت هذه الأسطرُ هناك لصار للصيانة حسابان ينحرف أحدُهما يوماً.
 *
 * **فالكتابةُ واحدة ولها نداءان**: الصيانةُ كاملةُ الأجر تناديها في معاملتها،
 * والاعتمادُ يناديها في معاملته — بالمبلغ المعتمَد وبهويّة الجهاز نفسِها.
 */
export async function postMaintenanceFee(tx: any, params: {
  patientId: number;
  branchId: number;
  serviceType: string;
  cost: number;
  deviceEpisodeId: number | null;
  /** لحظةُ القيد — غيابُها = الآن (الاعتمادُ الموروث يناديها بلا تاريخ). */
  at?: Date;
}): Promise<void> {
  if (!(params.cost > 0)) return;
  const caseRows: { id: number; caseType: string }[] = await tx
    .select({ id: patientCases.id, caseType: patientCases.caseType })
    .from(patientCases).where(eq(patientCases.patientId, params.patientId));
  const deviceCase = caseRows.find((c) => c.caseType === params.serviceType);
  if (deviceCase) {
    await tx.update(patientCases)
      .set({ cost: sql`${patientCases.cost} + ${params.cost}`, costSource: "manual", updatedAt: new Date() })
      .where(eq(patientCases.id, deviceCase.id));
  }
  await tx.update(patients)
    .set({ totalCost: sql`COALESCE(${patients.totalCost}, 0) + ${params.cost}` })
    .where(eq(patients.id, params.patientId));
  await tx.insert(costEntries).values({
    patientId: params.patientId, branchId: params.branchId,
    amount: params.cost, source: "maintenance", notes: "أجور صيانة",
    deviceEpisodeId: params.deviceEpisodeId,
    //  قسمُ الأجور هو حالةُ الجهاز المُصان بعينه (ترحيل ٠٥٦) — وهي نفسها
    //  التي رُفعت كلفتُها أعلاه، فلا مصدرَ حقيقةٍ ثانٍ.
    caseId: deviceCase?.id ?? null,
    ...(params.at ? { createdAt: params.at } : {}),
  });
}

// ---- order listing + enrichment ----------------------------------------------

export interface OrderFilters {
  branchId?: number;        // restrict to one branch
  branchIds?: number[];     // manager scope (allowed branches)
  serviceType?: string;
  /** **تصنيعٌ كامل أم صيانة** (طلبُ المالك ٢٠٢٦-١٠-٠٣). */
  /** و«متابعة» (٠٩٦) تُعدّ وحدها: `maintenance` = صيانةٌ لا متابعة، و`followup` = المتابعاتُ وحدها. */
  purpose?: "initial_build" | "maintenance" | "followup";
  stage?: string;
  status?: string;
  completed?: boolean;      // true = completed only, false = not completed
  expertUserId?: number;    // filter by expert (managers/admin), or forced for experts
  /** **قائمةُ الخبير نفسِه** (§4.jt): أمرٌ أُسند إليه فوق حدّ المتأخرين لا يراه حتى يعتمده المالك. */
  hideLateCapHeld?: boolean;
  search?: string;          // patient name contains
}

export interface OrderCard {
  id: number;
  patientId: number;
  patientName: string;
  /** رمزُ المريض — لورقة «الحالات غير المكتملة» (§4.gc). */
  patientCode: string | null;
  /** طلبُ إلغاءٍ معلَّق ينتظر المديرَ أو المسؤول (§4.gd) — شارةٌ على البطاقة. */
  cancelRequestedAt: Date | string | null;
  /** §4.jt — أُسند فوق حدّ المتأخرين وينتظر اعتمادَ المالك (الخبيرُ لا يراه). */
  lateCapHeld: boolean;
  /** §4.jt — طلبُ إخراجها من عدّاد الخبير معلَّق (`pending`) أو معتمَد (`approved`). */
  lateExclusion: "pending" | "approved" | null;
  branchId: number;
  branchName: string | null;
  serviceType: string;
  /** «متابعة» لا صيانة (٠٩٦) — أمرُ صيانةٍ بلا أجور. */
  isFollowup: boolean;
  itemType: string | null;   // prostheticType or supportType
  currentStage: string;
  status: string;
  expertUserId: number;
  expertName: string | null;
  assignedAt: string | null; // created_at
  /** آخرُ تحويلٍ من خبيرٍ إلى خبير (`reassigned` في التاريخ) أو `null` — «الأحدث أولاً» يرتّب بوصول الأمر إلى خبيره الحاليّ (§4.ee). */
  reassignedAt: string | null;
  /**
   * §4.ju — متى استلم الخبيرُ الحاليّ الأمرَ بالتحويل ومِمَّن (`null` لأمرٍ لم يُحوَّل). اليومُ يومُ التحويل،
   * أو يومُ اعتماد المالك إن كان التحويلُ إلى خبيرٍ فوق حدّ المتأخرين (لم يره قبل الاعتماد).
   */
  transferReceived: { at: string; fromName: string | null } | null;
  startedAt: string | null;
  expectedDeliveryDate: string | null;
  completedAt: string | null;
  finalResult: string | null;
  reworkCount: number;
  daysInStage: number;
  isOverdue: boolean;
  /**
   * سببُ التوقّف الحاليّ — داخليٌّ بحت (لا يصل المريض)، فارغٌ خارج حالات
   * التوقّف الأربع. أُضيف إلى العرض المشترك (تحكّمُ تباين تنبيهات التسليم،
   * 2026-08-31) كي تفرّق «التنبيهات» بين متأخّرٍ حقّاً ومتأخّرٍ بسببٍ مسجَّل
   * — لا استعلامَ ثانياً موازياً لـ`getOrderDetail`.
   */
  holdReasonCode: string | null;
  holdNote: string | null;
  /** **القالبُ الاختباري** (§4.bz): ينتظر النهائي؟ وموعدُه وكم مرّة، و`trialCallState` = ما تفعله الاستعلاماتُ اليوم. */
  trialAwaiting: boolean;
  trialFinalDate: string | null;
  trialSocketCount: number;
  trialCallState: TrialCallState;
}

function daysSince(d: Date | string | null | undefined): number {
  if (!d) return 0;
  return Math.max(0, Math.floor((Date.now() - new Date(d).getTime()) / 86_400_000));
}

// Builds the WHERE conditions common to expert / manager / admin listings.
function orderConditions(f: OrderFilters) {
  //  **والمحذوفُ يخرج من لوحة التصنيع** (ترحيل ٠٦٨): أمرُه باقٍ بسجلّه
  //  ويعود بعينه عند الاستعادة، ولا يُعرَض على خبيرٍ ليعمل عليه الآن.
  //  و`listOrders` تنضمّ إلى `patients` بـ`innerJoin` أصلاً، فالشرطُ يقع
  //  على الصفّ المنضَمّ نفسِه.
  const c: any[] = [activePatientDrizzle()];
  if (f.expertUserId !== undefined) c.push(eq(WO.expertUserId, f.expertUserId));
  if (f.hideLateCapHeld) c.push(sql`NOT EXISTS (SELECT 1 FROM expert_late_cap_requests lch
    WHERE lch.work_order_id = ${WO.id} AND lch.kind = 'assign' AND lch.status = 'pending')`);
  //  ══ **الفرعُ المُتاحُ له الملفّ يرى عملَ صاحبه** (ترحيل ٠٨٠) ══════════
  //  كان الشرطُ فرعَ الأمر وحده، فمريضٌ أُتيح ملفُّه لكربلاء يظهر في سجلّها
  //  ولا يظهر أمرُ تصنيعه في لوحتها — ويراه خبيرُه لأن قائمته ترشّح برقم
  //  الخبير بلا فرعٍ أصلاً. والإتاحةُ وصولٌ كامل: مَن يرى الملفَّ يرى عملَه.
  //  **والشرطُ اتّحادٌ لا استبدال** فلا يُخفي أمراً كان ظاهراً، **ولا يغيّر
  //  نسبةَ الأمر لفرعه** — المالُ والتقاريرُ لكلّ فرعٍ كما هي بحرفها.
  if (f.branchId !== undefined) {
    c.push(branchOrPatientAccessSql([f.branchId], "prosthetic_work_orders.branch_id",
      "prosthetic_work_orders.patient_id"));
  }
  if (f.branchIds && f.branchIds.length > 0) {
    c.push(branchOrPatientAccessSql(f.branchIds, "prosthetic_work_orders.branch_id",
      "prosthetic_work_orders.patient_id"));
  }
  if (f.serviceType) c.push(eq(WO.serviceType, f.serviceType));
  if (f.purpose === "followup") c.push(sql`${WO.maintenanceIsFollowup} = true`);
  else if (f.purpose) {
    c.push(sql`COALESCE(${WO.purpose}, 'initial_build') = ${f.purpose}`);
    if (f.purpose === "maintenance") c.push(sql`${WO.maintenanceIsFollowup} = false`);
  }
  if (f.stage) c.push(eq(WO.currentStage, f.stage));
  if (f.status) c.push(eq(WO.status, f.status));
  if (f.completed === true) c.push(eq(WO.status, "completed"));
  if (f.completed === false) c.push(sql`${WO.status} <> 'completed'`);
  // ══ البحث — نفس عقد سجلّ المرضى ═══════════════════════════════════════
  // كان هنا تطبيعٌ ثالثٌ مستقلّ: `translate(name,'أإآةى','اااهي') ILIKE`.
  // فالموظّف يكتب «احمذ» بخطأ حرفٍ فلا يجد شيئاً هنا ويجده في السجلّ،
  // ويكتب رمز المريض فلا يجد، ويكتب «٠٧٧٠» فلا يجد. وصار المصدر واحداً:
  // نفس الشرط ونفس السلّم ونفس الفهارس (ترحيل ٠٥٤).
  if (f.search && f.search.trim()) {
    c.push(buildPatientSearch(f.search, { trigram: trigramReady() }).where);
  }
  return c;
}

export async function listOrders(f: OrderFilters): Promise<OrderCard[]> {
  const conds = orderConditions(f);
  const rows = await db
    .select({
      id: WO.id, patientId: WO.patientId, branchId: WO.branchId,
      serviceType: WO.serviceType, purpose: WO.purpose, currentStage: WO.currentStage, status: WO.status,
      isFollowup: WO.maintenanceIsFollowup,
      expertUserId: WO.expertUserId, assignedAt: WO.createdAt, startedAt: WO.startedAt,
      expectedDeliveryDate: WO.expectedDeliveryDate, completedAt: WO.completedAt,
      finalResult: WO.finalResult,
      holdReasonCode: WO.holdReasonCode, holdNote: WO.holdNote,
      //  القالبُ الاختباري (§4.bz) — شريطُه في اللوحة وتفصيلُه على الصفّ.
      trialFinalDate: WO.trialFinalDate, trialSocketCount: WO.trialSocketCount, trialLastCallAt: WO.trialLastCallAt,
      patientName: patients.name, patientCode: patients.patientCode, cancelRequestedAt: WO.cancelRequestedAt, prostheticType: patients.prostheticType, supportType: patients.supportType,
      branchName: branches.name, expertName: systemUsers.displayName,
      deviceEpisodeId: WO.deviceEpisodeId,
      // ══ **ما يُصنَع من معاينة هذا الجهاز هو** (المرحلة الثانية، MULTI-2) ═══
      //  عمودُ المريض `prosthetic_type`/`support_type` تكتبه آخرُ معاينةٍ
      //  وُقّعت لأيّ جهاز، فبطاقةُ أمر A كانت تقرأ نوعَ B بعد معاينة B. أمرٌ
      //  له حلقةٌ بمعاينةٍ فعّالة يقرأ نوعَه من وصفتها هي — ولو تركته فارغاً
      //  يبقى فارغاً لا مقترَضاً. والأمرُ الموروث (بلا هويّة) على العمود كما كان.
      //  وتُقرأ الوصفةُ كاملةً لا حقلاً منها: قاعدةُ «أيُّ مفتاحٍ يكفي، وبلا
      //  مفتاحٍ نعود لملفّ المريض» تعيش في `episode_prescription.ts` وحدها،
      //  فلا تُكتَب مرّةً ثانيةً بـSQL هنا ثمّ تنحرف عنها.
      episodePrescription: sql<unknown>`(
        SELECT me.prescription
          FROM medical_exams me
         WHERE me.device_episode_id = ${WO.deviceEpisodeId}
           AND ${activeExamSql("me")}
         ORDER BY me.signed_at DESC, me.id DESC
         LIMIT 1)`,
      //  وما ملأه الاستعلاماتُ عند «اشترى» (§4.cq) — فالاسمُ المبنيّ (§4.dw) يقول السوكيتَ الذي اختاره البيع كما تقوله الاستمارة.
      episodeDeviceSpecs: sql<unknown>`(SELECT e.device_specs FROM patient_device_episodes e WHERE e.id = ${WO.deviceEpisodeId})`,
      //  سقفُ المتأخّرين (§4.jt): الإسنادُ ينتظر المالك · والحالةُ خارج العدّاد أو طلبُ إخراجها معلَّق.
      lateCapHeld: sql<boolean>`EXISTS (SELECT 1 FROM expert_late_cap_requests lc
        WHERE lc.work_order_id = ${WO.id} AND lc.kind = 'assign' AND lc.status = 'pending')`,
      lateExclusion: sql<string | null>`(SELECT lc.status FROM expert_late_cap_requests lc
        WHERE lc.work_order_id = ${WO.id} AND lc.kind = 'exclude' AND lc.status IN ('pending', 'approved')
        ORDER BY lc.id DESC LIMIT 1)`,
    })
    .from(WO)
    .innerJoin(patients, eq(patients.id, WO.patientId))
    .leftJoin(branches, eq(branches.id, WO.branchId))
    .leftJoin(systemUsers, eq(systemUsers.id, WO.expertUserId))
    .where(conds.length ? and(...conds) : sql`TRUE`)
    .orderBy(desc(WO.createdAt));

  return enrichOrders(rows);
}

/**
 *  محارفُ البياض كما يقطعها `String.prototype.trim` في جافاسكربت — تُحسب منها لا تُكتب باليد، فلا تنحرف `btrim` في القاعدة عن
 *  `writtenHoldExcuse` (البياضُ وحده لا عذر): `btrim` بلا وسيطٍ ثانٍ تقطع المسافةَ وحدها، والسطرُ الجديد والمسافةُ غيرُ القاطعة عذرٌ عندها.
 */
const JS_TRIM_CHARS: string = (() => {
  let out = "";
  for (let c = 1; c <= 0xffff; c++) {
    if (c >= 0xd800 && c <= 0xdfff) continue;
    const ch = String.fromCharCode(c);
    if (ch.trim() === "") out += ch;
  }
  return out;
})();

/**
 *  **عددُ «متأخرة بدون عذر» في القاعدة** (§4.ii) — شارةُ «التنبيهات» بلا تحميل الأوامر وتاريخها كلِّه.
 *  بمعنى `countsAsRedAlert` على بنود `buildDeliveryAlertItems` (`routes.ts`) حرفاً: النطاقُ نفسُه (`orderConditions` — المحذوفُ خارج،
 *  والفرعُ أو الملفُّ المُتاح)، والموعدُ موجودٌ وقبل «اليوم» بتقويم بغداد، والأمرُ لا مكتملٌ ولا ملغى، ولا عذرَ مكتوب (`writtenHoldExcuse`).
 *  واختبارُ `test:sidebar-badges` يطابقه بالقائمة على حدود اليوم والعذر والحالة والفرع والسلّة والخبير.
 */
export async function countRedDeliveryAlerts(f: OrderFilters, today: string): Promise<number> {
  const conds = orderConditions(f);
  const [row] = await db
    .select({ n: sql<number>`COUNT(*)::int` })
    .from(WO)
    .innerJoin(patients, eq(patients.id, WO.patientId))
    .where(and(
      ...conds,
      sql`${WO.expectedDeliveryDate} IS NOT NULL`,
      sql`${WO.expectedDeliveryDate} < ${today}::date`,
      sql`${WO.status} NOT IN ('completed', 'cancelled')`,
      sql`COALESCE(btrim(${WO.holdReasonCode}, ${JS_TRIM_CHARS}), '') = ''`,
    ));
  return Number(row?.n ?? 0);
}

/** نوعُ ما يُصنَع لبطاقة الأمر — من معاينة الجهاز إن قالته، وإلّا من ملفّ المريض. */
function itemTypeOf(r: {
  serviceType: string; prostheticType?: string | null; supportType?: string | null;
  episodePrescription?: unknown; episodeDeviceSpecs?: unknown;
}): string | null {
  const fromFile = r.serviceType === "medical_support"
    ? (r.supportType ?? null) : (r.prostheticType ?? null);
  if (r.serviceType !== "prosthetic" && r.serviceType !== "medical_support") return fromFile;
  const rx = r.episodePrescription;
  if (!rx || typeof rx !== "object" || Array.isArray(rx)) return fromFile;
  const specs = deviceSpecsFromPrescription(r.serviceType, rx as Record<string, unknown>);
  //  **بلا مفتاحٍ واحد ليست حقيقةً عن الجهاز** ⟶ ملفُّ المريض كما كان. وبمفتاحٍ
  //  واحدٍ فأكثر يصير الجهازُ هو المصدر: نوعٌ لم تقله وصفتُه يبقى فارغاً **لا
  //  مستعاراً** من عمودٍ كتبه جهازٌ آخر.
  if (!hasAnySpec(specs)) return fromFile;
  //  ومبتورُ الطرفين بنوعين مختلفين يُقرأ «يمين: … · يسار: …» لا فراغاً (§4.de)، **ونوعُ الطرف مبنيّاً** كالاستمارة (§4.dw التكملة ٢).
  return (r.serviceType === "medical_support" ? specs.supportType
    : prostheticTypeText(mergeDeviceSpecs(specs, r.episodeDeviceSpecs))) || null;
}

async function enrichOrders(rows: any[]): Promise<OrderCard[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);

  // عدد مرات إعادة العمل لكل أمر — استعلام مجمَّع واحد، يشمل الصفوف
  // القديمة (recast/resocket) فلا يضيع تاريخها.
  const rework = await db
    .select({ workOrderId: RW.workOrderId, reworkType: RW.reworkType, n: sql<number>`COUNT(*)::int` })
    .from(RW)
    .where(inArray(RW.workOrderId, ids))
    .groupBy(RW.workOrderId, RW.reworkType);
  const reworkByOrder = new Map<number, number>();
  for (const r of rework) {
    reworkByOrder.set(r.workOrderId, (reworkByOrder.get(r.workOrderId) ?? 0) + Number(r.n));
  }

  // متى دخل كل أمر مرحلته الحالية. السجلّ يحمل الأكواد القديمة كما هي
  // (الترحيل 045 لم يمسّه عمداً)، فالمقارنة الحرفية تفشل على كل أمر قديم —
  // ولذلك يمرّ الحساب كلّه عبر `currentStageEnteredAt` المطبِّعة.
  // ويلزمها `fromStage` لتميّز الدخولَ من الحركة داخل المرحلة نفسها.
  const hist = await db
    .select({
      workOrderId: WH.workOrderId, actionType: WH.actionType, fromStage: WH.fromStage, toStage: WH.toStage,
      createdAt: WH.createdAt, fromExpertUserId: WH.fromExpertUserId,
    })
    .from(WH)
    .where(inArray(WH.workOrderId, ids));
  const histByOrder = new Map<number, StageHistoryRow[]>();
  //  وآخرُ تحويلٍ لكلّ أمر (§4.ee) — من الأسطر نفسِها، بلا استعلامٍ ثانٍ.
  const reassignedByOrder = new Map<number, Date>();
  //  §4.ju — مَن سلّم الخبيرَ الحاليّ الأمرَ (آخرُ تحويل)، واعتمادُ المالك لإسنادٍ محجوز بعده هو يومُ الاستلام الفعليّ.
  const lastTransferFrom = new Map<number, number | null>();
  const capApprovedAt = new Map<number, Date>();
  for (const h of hist) {
    if (h.actionType === "reassigned" && h.createdAt) {
      const at = new Date(h.createdAt);
      const prev = reassignedByOrder.get(h.workOrderId);
      if (!prev || at > prev) {
        reassignedByOrder.set(h.workOrderId, at);
        lastTransferFrom.set(h.workOrderId, h.fromExpertUserId ?? null);
      }
    }
    if (h.actionType === "late_cap_approved" && h.createdAt) {
      const at = new Date(h.createdAt);
      const prev = capApprovedAt.get(h.workOrderId);
      if (!prev || at > prev) capApprovedAt.set(h.workOrderId, at);
    }
    const list = histByOrder.get(h.workOrderId) ?? [];
    list.push({ fromStage: h.fromStage, toStage: h.toStage, at: h.createdAt });
    histByOrder.set(h.workOrderId, list);
  }

  const fromIds = Array.from(new Set(Array.from(lastTransferFrom.values()).filter((v): v is number => v != null)));
  const fromNames = new Map<number, string>();
  if (fromIds.length) {
    const us = await db.select({ id: systemUsers.id, displayName: systemUsers.displayName })
      .from(systemUsers).where(inArray(systemUsers.id, fromIds));
    for (const u of us) fromNames.set(u.id, u.displayName);
  }
  const receivedOf = (orderId: number): { at: string; fromName: string | null } | null => {
    const at = reassignedByOrder.get(orderId);
    if (!at) return null;
    const approved = capApprovedAt.get(orderId);
    const fromId = lastTransferFrom.get(orderId) ?? null;
    return {
      at: (approved && approved > at ? approved : at).toISOString(),
      fromName: fromId == null ? null : (fromNames.get(fromId) ?? `#${fromId}`),
    };
  };

  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Baghdad" });
  return rows.map((r) => {
    const stageEntered =
      currentStageEnteredAt(
        { currentStage: r.currentStage, serviceType: r.serviceType, purpose: r.purpose },
        histByOrder.get(r.id) ?? [],
      ) ?? r.startedAt ?? r.assignedAt;
    const isOverdue = isOrderOverdue(r.expectedDeliveryDate, r.status, today);
    const trialAwaiting = isTrialAwaiting({ status: r.status, holdReasonCode: r.holdReasonCode });
    const trialFinalDate = r.trialFinalDate ? String(r.trialFinalDate).slice(0, 10) : null;
    const lastCallDay = r.trialLastCallAt
      ? new Date(r.trialLastCallAt).toLocaleDateString("en-CA", { timeZone: "Asia/Baghdad" }) : null;
    return {
      id: r.id,
      patientId: r.patientId,
      patientName: r.patientName,
      patientCode: r.patientCode ?? null,
      cancelRequestedAt: r.cancelRequestedAt ?? null,
      lateCapHeld: r.lateCapHeld === true,
      lateExclusion: r.lateExclusion === "pending" || r.lateExclusion === "approved" ? r.lateExclusion : null,
      branchId: r.branchId,
      branchName: r.branchName ?? null,
      serviceType: r.serviceType,
      purpose: r.purpose ?? "initial_build",
      isFollowup: r.isFollowup === true,
      itemType: itemTypeOf(r),
      currentStage: r.currentStage,
      status: r.status,
      expertUserId: r.expertUserId,
      expertName: r.expertName ?? null,
      assignedAt: r.assignedAt ? new Date(r.assignedAt).toISOString() : null,
      reassignedAt: reassignedByOrder.get(r.id)?.toISOString() ?? null,
      transferReceived: receivedOf(r.id),
      startedAt: r.startedAt ? new Date(r.startedAt).toISOString() : null,
      expectedDeliveryDate: r.expectedDeliveryDate ? String(r.expectedDeliveryDate) : null,
      completedAt: r.completedAt ? new Date(r.completedAt).toISOString() : null,
      finalResult: r.finalResult ?? null,
      reworkCount: reworkByOrder.get(r.id) ?? 0,
      daysInStage: daysSince(stageEntered),
      isOverdue,
      holdReasonCode: r.holdReasonCode ?? null,
      holdNote: r.holdNote ?? null,
      trialAwaiting,
      trialFinalDate,
      trialSocketCount: Number(r.trialSocketCount ?? 0),
      trialCallState: trialAwaiting ? trialCallState(trialFinalDate, lastCallDay, today) : null,
    };
  });
}

/**
 *  «متأخر» — **تعريفٌ واحد**: مضى موعدُ تسليمه بتقويم بغداد، ولم يكتمل ولم
 *  يُلغَ. تقرؤه القائمةُ وصفحةُ الأمر ولوحةُ الأداء، فلا يقول موضعٌ «متأخر»
 *  ويقول غيرُه «في موعده» للأمر نفسِه.
 */
export function isOrderOverdue(
  expectedDeliveryDate: unknown, status: string, today: string,
): boolean {
  return !!expectedDeliveryDate && status !== "completed" && status !== "cancelled"
    && String(expectedDeliveryDate) < today;
}

// ---- single order (raw, for authorization checks) ----------------------------

export async function getRawOrder(id: number): Promise<ProstheticWorkOrder | undefined> {
  const [row] = await db.select().from(WO).where(eq(WO.id, id));
  return row;
}

// Full detail for the detail page — expert-safe patient projection + timeline.
export async function getOrderDetail(id: number) {
  const [order] = await db
    .select({
      id: WO.id, patientId: WO.patientId, branchId: WO.branchId, serviceType: WO.serviceType,
      purpose: WO.purpose, isFollowup: WO.maintenanceIsFollowup,
      status: WO.status, currentStage: WO.currentStage, expectedDeliveryDate: WO.expectedDeliveryDate,
      // سبب التوقّف — تقرؤه بطاقة «متوقّف» في صفحة الأمر. داخلي: هذه النقطة
      // للخبير والإدارة، ولا يمرّ منها شيء إلى المريض.
      holdReasonCode: WO.holdReasonCode, holdNote: WO.holdNote,
      //  القالبُ الاختباري (§4.bz) — بطاقتُه وزرُّه في صفحة الأمر.
      trialSocketCount: WO.trialSocketCount, trialFinalDate: WO.trialFinalDate,
      trialDeliveredAt: WO.trialDeliveredAt, trialLastCallAt: WO.trialLastCallAt, trialLastCallNote: WO.trialLastCallNote,
      startedAt: WO.startedAt, completedAt: WO.completedAt, finalResult: WO.finalResult,
      finalNotes: WO.finalNotes, expertUserId: WO.expertUserId, assignedBy: WO.assignedBy,
      createdAt: WO.createdAt,
      //  طلبُ الإلغاء المعلَّق (§4.gd) — بطاقتُه وزرّا الموافقة والرفض في صفحة الأمر.
      cancelRequestedAt: WO.cancelRequestedAt, cancelRequestedBy: WO.cancelRequestedBy, cancelRequestNote: WO.cancelRequestNote,
      cancelRequestedByName: sql<string | null>`(SELECT display_name FROM system_users WHERE id = ${WO.cancelRequestedBy})`,
      adminVoided: sql<boolean>`(${WO.adminVoidReversalId} IS NOT NULL)`,
      branchName: branches.name, expertName: systemUsers.displayName,
      //  **هويّةُ الجهاز** (المرحلة الثانية، MULTI-2): الأمرُ يعرف حلقتَه، فتُقرأ
      //  مواصفاتُه من معاينة تلك الحلقة لا من أعمدة المريض المشتركة.
      deviceEpisodeId: WO.deviceEpisodeId,
      requestedItem: PDE.requestedItem,
      //  **وأجزاءُ الطلب الإضافيّة** (§4.ct) — الخبيرُ يصنع القالبَ والسليكونَ والقدمَ معاً.
      extraComponents: PDE.extraComponents,
      deviceSequence: PDE.sequenceNumber,
      //  **ولا مالَ هنا** — صفحةُ الأمر يفتحها الخبيرُ المسنَد بلا صلاحية مال، ولا شاشةَ تقرأ منها
      //  سعراً. مالُ العملية بابُه `getAllOrdersForPatient` خلف `includeMoney` (§4.al).
      sequenceNumber: PDE.sequenceNumber,
    })
    .from(WO)
    .leftJoin(branches, eq(branches.id, WO.branchId))
    .leftJoin(systemUsers, eq(systemUsers.id, WO.expertUserId))
    .leftJoin(PDE, eq(PDE.id, WO.deviceEpisodeId))
    .where(eq(WO.id, id));
  if (!order) return null;

  // ══ **مواصفاتُ هذا الجهاز من معاينته هو** — والمصدرُ مُعلَن ═══════════════
  //  أعمدةُ المريض (`expertPatientColumns`) كتبتها آخرُ معاينةٍ وُقّعت لأيّ
  //  جهازٍ من أجهزته: بعد معاينة B كانت صفحةُ أمر A تعرض نوعَ B وجهتَه، وبعد
  //  معاينة مسندٍ تعرض جهةَ المسند على أمر الطرف. فالمواصفاتُ تُقرأ من وصفة
  //  حلقة الأمر (أحدثُ معاينةٍ فعّالة عليها — والتحريرُ السريريّ اللاحق لها
  //  يظهر هنا لأنه يكتب على الصفّ نفسِه)، ويُقال `source: "patient_file"` بصدق
  //  للأمر الموروث بلا هويّة جهاز أو بلا معاينةٍ فعّالة — لا خلطٌ صامت.
  //  **وفشلُ قراءتها لا يُغلق صفحةَ الأمر**: أعطالُ القراءة تُعطّل عملَ الخبير
  //  كلَّه بلا داعٍ، والبديلُ الصادقُ حاضر — أعمدةُ الملفّ معروضةٌ دائماً تحتها.
  //  (النصفُ الماليُّ في `startDeviceSaleOperationallyTx` **لا يُغلَّف عمداً**:
  //  هناك إسقاطُ البيع هو الفشلُ الصحيح، لا لقطةٌ ناقصة تُكتب صامتة.)
  let deviceSpecs: OrderDeviceSpecs = { source: "patient_file" };
  if (order.serviceType === "prosthetic" || order.serviceType === "medical_support") {
    try {
      deviceSpecs = await orderDeviceSpecs(order.deviceEpisodeId ?? null, order.serviceType);
    } catch (err) {
      console.error("[manufacturing] reading device exam specs failed:", err);
    }
  }

  //  **وأمرُ ملفٍّ محذوفٍ لا يُفتَح** (ترحيل ٠٦٨): بلا مريضٍ يعود `null`
  //  فتُردّ الصفحةُ ٤٠٤ — وهو الصدق، الأمرُ باقٍ لكن ملفَّه خرج من النظام.
  const [patient] = await db.select(expertPatientColumns).from(patients)
    .where(and(eq(patients.id, order.patientId), activePatientDrizzle()));
  if (!patient) return null;
  const timeline = await db.select({
    id: WH.id, actionType: WH.actionType, fromStage: WH.fromStage, toStage: WH.toStage,
    notes: WH.notes, performedBy: WH.performedBy, createdAt: WH.createdAt,
    performedByName: systemUsers.displayName,
  })
    .from(WH)
    .leftJoin(systemUsers, eq(systemUsers.id, WH.performedBy))
    .where(eq(WH.workOrderId, id))
    .orderBy(asc(WH.createdAt));
  const rework = await db.select({
    id: RW.id, reworkType: RW.reworkType, reasonCode: RW.reasonCode, reasonDetails: RW.reasonDetails,
    stageWhenDetected: RW.stageWhenDetected, createdBy: RW.createdBy, createdAt: RW.createdAt,
    createdByName: systemUsers.displayName,
  })
    .from(RW)
    .leftJoin(systemUsers, eq(systemUsers.id, RW.createdBy))
    .where(eq(RW.workOrderId, id))
    .orderBy(desc(RW.createdAt));

  // عدّاد واحد: نوع إعادة العمل صار واحداً، والصفوف القديمة
  // (recast/resocket) تُحتسب معه فلا يضيع تاريخها.
  const reworkCount = rework.length;

  // سجلّ مواعيد التسليم — مشتقّ من `prosthetic_work_history` لا من جدول
  // جديد. الموعد الحالي وحده لا يكفي: مَن يقرأ الأمر يحتاج أن يرى كم مرّة
  // تحرّك الوعد ولماذا، وإلا صار التأخير بلا تفسير.
  const dateChanges = timeline
    .filter((h) => h.actionType === "date_change")
    .map((h) => ({
      id: h.id,
      ...parseDeliveryDateNote(h.notes),
      byName: h.performedByName ?? null,
      at: h.createdAt ? new Date(h.createdAt).toISOString() : null,
    }));

  return {
    order: {
      ...order,
      expectedDeliveryDate: order.expectedDeliveryDate ? String(order.expectedDeliveryDate) : null,
      startedAt: order.startedAt ? new Date(order.startedAt).toISOString() : null,
      completedAt: order.completedAt ? new Date(order.completedAt).toISOString() : null,
      createdAt: order.createdAt ? new Date(order.createdAt).toISOString() : null,
      reworkCount,
      //  صفحةُ الأمر تقول «متأخر بعذر» أو «متأخر بدون عذر» — بالتعريف نفسِه
      //  الذي تعدّ به القائمةُ واللوحة، لا بحسابٍ ثالثٍ في المتصفّح.
      isOverdue: isOrderOverdue(order.expectedDeliveryDate, order.status,
        new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Baghdad" })),
    },
    patient: patient ? { ...patient, branchName: order.branchName ?? null } : null,
    deviceSpecs,
    timeline,
    rework,
    dateChanges,
  };
}

// Whether the order has left its FIRST stage. Used to gate who may reassign
// (reception only before work has started). Purpose-aware: a maintenance
// order's first stage is still `new_assignment`, not the build pipeline's.
export function hasStarted(order: ProstheticWorkOrder): boolean {
  return order.currentStage !== firstStageFor(order.serviceType, order.purpose) || !!order.startedAt;
}

// ---- mutations (all append a history row) ------------------------------------

/**
 * ينقل الأمر إلى مرحلة. **لا يلمس الحالة إطلاقاً** — عدا الإنهاء التلقائي
 * عند التسليم أو إنجاز الصيانة، وهو ليس «توقّفاً» بل نهاية المسار.
 *
 * التحقّق من أن الانتقال مشروع (التالية فقط، أو رجوع بإعادة عمل، أو مخرج
 * إداري) يقع في طبقة النقاط قبل الوصول إلى هنا.
 */
export async function updateStage(params: {
  order: ProstheticWorkOrder;
  toStage: string;
  /** نوع السطر في السجلّ: تقدّم عادي أم رجوع بإعادة عمل. */
  actionType?: "stage_change" | "rework";
  notes?: string | null;
  // The promised delivery date, captured when the expert reaches the mold stage.
  // Applied ONLY when the order has no delivery date yet (first commitment) —
  // it is INDEPENDENT of the stage timeline and never overwrites an existing
  // date here, so the promised date stays fixed for accuracy tracking.
  deliveryDate?: string | null;
  /** الحالة الجديدة — تُمرَّر فقط من مسارَي الاستئناف وإعادة العمل. */
  newStatus?: string | null;
  finalResult?: string | null;
  finalNotes?: string | null;
  performedBy: number | null;
  /** على أيّ أساسٍ أُذِن بالكتابة — يُعاد فحصُه تحت القفل (`WriteAuthority`). */
  authority: WriteAuthority;
  /** التصحيحُ الإداريّ: حدثُ المرحلة يُكتب بلا رسالة للمريض (البند ٢٢). والموعدُ الأوّل يصله كعادته. */
  silentStageEvent?: boolean;
}): Promise<ProstheticWorkOrder> {
  const { order, toStage } = params;
  const delivered = toStage === "delivered";
  // "تم إنجاز صيانة القالب/الطرف/المسند" is the terminal step of a maintenance
  // episode: reaching it completes the order in the same action, so status and
  // stage can never contradict each other again.
  const maintenanceDone = MAINTENANCE_DONE_STAGES.has(toStage);
  return await db.transaction(async (tx) => {
    const live = await lockOrder(tx, order.id);
    assertWriteAuthority(live, params.authority);

    // **الأمر المنتهي لا يتحرّك.** ولا تُغني عنه مقارنةُ الانحراف تحتَه:
    // لقطةٌ تقول `completed` تساوي الحالَ `completed` فتمرّ المقارنة، فيصير
    // المخرج الإداري باباً يُرجع أمراً سُلِّم إلى «التصنيع» وحالته مكتمل.
    // وإعادة فتح أمرٍ منتهٍ — إن لزمت يوماً — عمليةٌ صريحة مدقَّقة، لا
    // استعمالٌ جانبي لمخرج التصحيح.
    assertNotTerminal(live);

    // القفل يسلسل ولا يُبطل: الطلب الثاني ينتظر ثم ينفّذ **بمعطياته هو**.
    // فطلبان بُنيا على `measurements` ينتجان تقدّمين وسطرين، والثاني يصف
    // انتقالاً من مرحلة غادرها الأمر. وطلبٌ بُني على `active` يعيد أمراً
    // أُلغي أو أُوقِف بعده إلى العمل بصمت. المقارنة هنا تمنع الاثنين.
    if (live.currentStage !== order.currentStage || live.status !== order.status) {
      throw new WorkOrderConflictError(live);
    }
    const fromStage = live.currentStage;

    // `COALESCE` كانت تمنع الكتابة المزدوجة لكنها لا تقول **مَن** كتب:
    // كاتبان اختارا التاريخ نفسه يجد كلاهما قيمته في الصفّ بعد التحديث،
    // فيسجّل كلاهما «أنا مَن التزم». القفل يحسمها بحقيقة واحدة — مَن وجد
    // العمود فارغاً هو صاحب الالتزام، وحده.
    const commitsDate = !!params.deliveryDate && live.expectedDeliveryDate === null;

    const patch: any = { currentStage: toStage, updatedAt: new Date() };
    if (!live.startedAt && fromStage === firstStageFor(order.serviceType, order.purpose)) patch.startedAt = new Date();
    if (commitsDate) patch.expectedDeliveryDate = params.deliveryDate;
    if (params.newStatus) patch.status = params.newStatus;
    //  ══ **العذرُ المكتوب لا يمحوه التقدّم** (قرارُ المالك ٢٠٢٦-٠٩-٢٤) ══════
    //  «لا يضيع عذرٌ مهما كان». كان التقدّمُ يُفرغ `holdReasonCode`/`holdNote`
    //  فيعود أمرٌ متأخّرٌ كتب خبيرُه سببَ تأخيره أحمرَ كأنّ شيئاً لم يُكتب.
    //  فالعذرُ يبقى حتى **ينتهي الأمر** (تسليمٌ أو إنجازُ صيانةٍ أدناه، أو
    //  إلغاء) أو **يحلّ محلَّه عذرٌ أحدث** («توقّف / مشكلة» مرّةً ثانية).
    // ختمٌ واحد للحظة واحدة: تسليم الحلقة هو تسليم أمرها بعينه، فلو ولّد
    // كلٌّ وقته لاختلف الرقمان بأجزاء الثانية وصار لكل جدولٍ روايةٌ.
    const completedAt = new Date();
    if (delivered) {
      patch.status = "completed";
      patch.completedAt = completedAt;
      patch.holdReasonCode = null;
      patch.holdNote = null;
      patch.finalResult = params.finalResult ?? null;
      if (params.finalNotes) patch.finalNotes = params.finalNotes;
    }
    if (maintenanceDone) {
      patch.status = "completed";
      patch.completedAt = completedAt;
      //  انتهى الأمر فانتهى عذرُه — كالتسليم أعلاه بحرفه.
      patch.holdReasonCode = null;
      patch.holdNote = null;
      if (params.finalNotes) patch.finalNotes = params.finalNotes;
    }
    //  **طلبُ الإلغاء المعلَّق يسقط بانتهاء الأمر** (مراجعة Codex على #714): الخبيرُ طلب الإلغاء ثمّ أكمل
    //  الأمرَ قبل ردّ المدير — والرفضُ والسحبُ يرفضان المنتهي، فيبقى طلبٌ بلا قرارٍ إلى الأبد. فيُمحى هنا
    //  في المعاملة نفسِها ويُكتب سطرُ «سقوط طلب الإلغاء» بعد سطر الانتقال.
    const lapsedRequest = (delivered || maintenanceDone) && live.cancelRequestedAt != null;
    if (lapsedRequest) Object.assign(patch, CLEARED_CANCEL_REQUEST);
    const [updated] = await tx.update(WO).set(patch).where(eq(WO.id, order.id)).returning();

    // حلقةُ الجهاز تتبع أمرها إلى نهايته — في المعاملة نفسها. والحارسان
    // (رابطٌ موجود، وغرضٌ بناءٌ أولي) داخل الدالّة، فالصيانة لا تُنهي
    // حلقةً أبداً: جهازٌ يُصان جهازٌ قائم.
    if (delivered) {
      await syncEpisodeToOrderTerminalState(tx, updated, {
        status: "delivered", at: completedAt,
      });
      //  **واستلامُ الجهاز حضورٌ** — زيارةٌ في سجلّ المريض بالمعاملة نفسِها (§4.aw).
      await recordAttendanceVisitTx(tx, {
        patientId: updated.patientId, serviceType: updated.serviceType, branchId: updated.branchId,
        deviceEpisodeId: updated.deviceEpisodeId ?? null, reason: ATTENDANCE_REASONS.delivery,
        createdBy: params.performedBy,
      });
    }

    const [moved] = await tx.insert(WH).values({
      workOrderId: order.id,
      actionType: delivered ? "delivered" : (params.actionType ?? "stage_change"),
      fromStage, toStage,
      notes: params.notes ?? null,
      performedBy: params.performedBy,
    }).returning({ id: WH.id });
    if (lapsedRequest) {
      await insertCancelRequestLapsed(tx, order.id, toStage, delivered ? "بتسليم الأمر" : "بإنجاز الصيانة", params.performedBy);
    }

    // حدث المريض — في المعاملة نفسها، فالأمر وسجلّه وحدثه ينجحون معاً أو
    // يفشلون معاً. ويشمل هذا المسارَ الإداري: تصحيحُ الإدارة يحرّك المرحلة
    // فعلاً، فالمريض يرى موضعه الجديد (بلا سبب التصحيح).
    // وشرط التغيّر مقصود: «تصحيح» إلى المرحلة نفسها ليس انتقالاً.
    if (toStage !== fromStage) {
      await recordStageEvent(tx, {
        order: updated, stage: toStage, historyId: moved.id,
        silent: params.silentStageEvent,
      });
    }
    //  **تنبيهُ الاستقبال** (§4.by): «جاهز للتجربة والتسليم» يستدعي المريض، والتسليمُ (أو إنجازُ الصيانة) للعلم.
    if (toStage !== fromStage && (toStage === "ready_for_fitting" || delivered || maintenanceDone)) {
      await notifyStage(tx, {
        orderId: order.id, patientId: updated.patientId, branchId: updated.branchId,
        stage: delivered || maintenanceDone ? "delivered" : "ready_for_fitting", actorUserId: params.performedBy,
      });
    }
    // الموعد الأول يُلتزَم به عادةً **هنا** — في نافذة بلوغ القالب، لا في
    // نافذة الموعد المستقلّة. فلولا هذا السطر لَما ظهر أشيعُ التزامٍ بموعد
    // في سجلّ المواعيد إطلاقاً، وبدا الأمر كأنّ موعده وُلد من العدم.
    // والخاسر في السباق يمضي في نقل المرحلة ولا يدّعي التزاماً ليس له.
    if (commitsDate) {
      const [dateRow] = await tx.insert(WH).values({
        workOrderId: order.id,
        actionType: "date_change",
        fromStage: toStage, toStage,
        notes: deliveryDateSetNote(params.deliveryDate!),
        performedBy: params.performedBy,
      }).returning({ id: WH.id });
      // ويستحقّ خبرَه كذلك — مرّةً واحدة. والسباق محسومٌ قبله: `commitsDate`
      // لا تصدق إلا لمن وجد العمود فارغاً **تحت القفل**، فالخاسر لا يصل
      // هنا أصلاً ولا يُصدر حدثاً ثانياً لموعدٍ لم يلتزم به.
      await recordDeliveryDateEvent(tx, {
        order: updated,
        expectedDeliveryDate: params.deliveryDate!,
        historyId: dateRow.id,
      });
    }
    return updated;
  });
}

/**
 * كاتبٌ آخر حرّك الموعد بيننا وبين قراءتنا. لا يُكتب فوقه بصمت — ولا
 * يُسجَّل سطرٌ يدّعي أنّنا انتقلنا من موعدٍ لم يعد قائماً.
 */
export class DeliveryDateConflictError extends Error {
  readonly currentDate: string | null;
  constructor(currentDate: string | null) {
    super("delivery date changed by another writer");
    this.name = "DeliveryDateConflictError";
    this.currentDate = currentDate;
  }
}

/**
 * تغيّر الأمر بين قراءة الطلب وتنفيذه.
 *
 * القفل يسلسل الطلبات زمنياً لكنه **لا يُبطل** طلباً بُني على حال قديمة:
 * الثاني ينتظر ثم ينفّذ بمعطياته هو. فبلا هذه المقارنة يمرّ تقدّمٌ مكرّر،
 * ويعود أمرٌ ألغاه غيرُنا إلى `active` بصمت، ويُكتب سطرٌ يصف حالاً زالت.
 */
export class WorkOrderConflictError extends Error {
  readonly currentStage: string;
  readonly status: string;
  constructor(state: { currentStage: string; status: string }) {
    super("work order changed by another writer");
    this.name = "WorkOrderConflictError";
    this.currentStage = state.currentStage;
    this.status = state.status;
  }
}

/**
 * **على أيّ أساسٍ أُذِن بالكتابة** — ويُعاد فحصُه تحت القفل (مراجعة Codex على ٤٠٥).
 *
 * `loadWritable` تأذن لثلاثة: المسؤولِ، ومديرِ الفرع في نطاقه، والخبيرِ المسنَد.
 * والأوّلان سلطتُهما دورُهما ونطاقُهما، لا تتبع مَن هو الخبير. أمّا الخبيرُ فسلطتُه
 * **هي الإسنادُ نفسُه** — وكانت تُقرأ قبل القفل وحدَه. فإسنادٌ إلى خبيرٍ آخر يلتزم
 * بين الفحص والقفل كان يترك طلبَ الأوّل يكتب **بعد أن فقد الأمر**: يوقفه ويستأنفه،
 * ويُرجعه بمرحلة، ويلتزم بموعد تسليمه — مُعادٌ حيّاً في الأبواب الستّة المتاحة له.
 *
 * فيُمرَّر الأساسُ إلى كلّ كاتب، ويُحكَم على **الصفّ المقفول** لا على اللقطة:
 * - `role` — لا شيءَ يُعاد فحصُه هنا، فالمديرُ والمسؤولُ لا يُردّان لأن الخبيرَ تغيّر.
 * - `assignment` — الأمرُ ما زال مسنَداً إلى هذا الخبير بعينه، وإلّا فلا كتابة.
 *
 * والفحصُ على **الإسناد الحاليّ** لا على «أتغيّر؟»: أمرٌ أُسنِد إلى غيره ثمّ أُعيد إليه
 * قبل القفل هو أمرُه لحظةَ الكتابة، فيكتب.
 */
export type WriteAuthority =
  | { readonly via: "role" }
  | { readonly via: "assignment"; readonly expertUserId: number };

/**
 * الخبيرُ لم يعد صاحبَ الأمر لحظةَ القفل. صنفٌ فرعيٌّ من `WorkOrderConflictError`
 * عمداً: كلُّ نقطةٍ تلتقط التعارضَ تلتقطه فلا يبقى طلبٌ بلا ردّ، ومعالجُ النقاط يقرؤه
 * قبل أبيه فيقول الحقيقةَ بعينها — لا «حدّث وأعد المحاولة» لمحاولةٍ مردودةٍ أصلاً.
 */
export class WorkOrderReassignedError extends WorkOrderConflictError {
  constructor(state: { currentStage: string; status: string }) {
    super(state);
    this.name = "WorkOrderReassignedError";
  }
}

/** قيمة عمود التاريخ كنصّ `YYYY-MM-DD` أو `null`. */
function dateStr(v: unknown): string | null {
  return v ? String(v).slice(0, 10) : null;
}

interface LockedOrder {
  currentStage: string;
  status: string;
  expectedDeliveryDate: string | null;
  expertUserId: number;
  startedAt: Date | null;
  /** سببُ التوقّف المكتوب كما هو في الصفّ — يقرؤه `documentHoldReason` تحت القفل. */
  holdReasonCode: string | null;
  /** طلبُ إلغاءٍ معلَّق — يُمحى تحت القفل حين ينتهي الأمر بغير قرارٍ عليه. */
  cancelRequestedAt: Date | null;
}

/**
 * يقفل صفّ الأمر داخل المعاملة ويُرجع حاله **الحقيقي** لحظتَها.
 *
 * القفل هو الفرق كلّه: من هنا حتى نهاية المعاملة لا يستطيع كاتبٌ آخر أن
 * يغيّر الصفّ — فما نقرؤه هو ما سنكتب فوقه، لا صورةً قديمة عنه. وكل قرار
 * أو سطرِ سجلٍّ يخصّ هذه الحقول يُبنى على المُرجَع من هنا لا على اللقطة.
 */
async function lockOrder(tx: any, orderId: number): Promise<LockedOrder> {
  const [locked] = await tx
    .select({
      currentStage: WO.currentStage, status: WO.status,
      expectedDeliveryDate: WO.expectedDeliveryDate,
      expertUserId: WO.expertUserId, startedAt: WO.startedAt,
      holdReasonCode: WO.holdReasonCode,
      cancelRequestedAt: WO.cancelRequestedAt,
    })
    .from(WO)
    .where(eq(WO.id, orderId))
    .for("update");
  return {
    currentStage: locked?.currentStage ?? "",
    status: locked?.status ?? "",
    expectedDeliveryDate: dateStr(locked?.expectedDeliveryDate),
    expertUserId: locked?.expertUserId ?? 0,
    startedAt: locked?.startedAt ?? null,
    holdReasonCode: locked?.holdReasonCode ?? null,
    cancelRequestedAt: locked?.cancelRequestedAt ?? null,
  };
}

/** الأمر المنتهي لا يُكتب عليه شيء — والحكم من الصفّ المقفول لا من اللقطة. */
function assertNotTerminal(live: LockedOrder) {
  if (live.status === "completed" || live.status === "cancelled") {
    throw new WorkOrderConflictError(live);
  }
}

/**
 * أساسُ الإذن ما زال قائماً على الصفّ المقفول (`WriteAuthority`). ويُنادى **أوّلَ**
 * ما بعد القفل: مَن لم يعد مأذوناً يُقال له ذلك، لا تفاصيلُ حالٍ لم يعد له.
 */
function assertWriteAuthority(live: LockedOrder, authority: WriteAuthority) {
  if (authority.via === "assignment" && live.expertUserId !== authority.expertUserId) {
    throw new WorkOrderReassignedError(live);
  }
}

export async function updateDeliveryDate(params: {
  order: ProstheticWorkOrder;
  expectedDeliveryDate: string;
  performedBy: number | null;
  // Mandatory (enforced by the route) whenever an EXISTING date is being
  // changed — the promised date is what delivery accuracy is measured
  // against, so moving it must carry its justification into the record.
  reason?: string | null;
  /**
   * الموعد الذي **بُني عليه** الطلب: ما كان معروضاً أمام المستخدم. غيابه
   * يعني «قِس على اللقطة التي قرأها الخادم» — والأدقّ أن ترسله الواجهة،
   * فتبويبةٌ قديمة تُردّ بتعارض بدل أن تكتب فوق قرار غيرها.
   */
  ifCurrentDate?: string | null;
  /** على أيّ أساسٍ أُذِن بالكتابة — يُعاد فحصُه تحت القفل (`WriteAuthority`). */
  authority: WriteAuthority;
}): Promise<ProstheticWorkOrder> {
  const { order, expectedDeliveryDate } = params;
  const base = params.ifCurrentDate !== undefined
    ? dateStr(params.ifCurrentDate)
    : dateStr(order.expectedDeliveryDate);

  return await db.transaction(async (tx) => {
    const live = await lockOrder(tx, order.id);
    assertWriteAuthority(live, params.authority);
    // الموعد هو الوعد الذي تُقاس عليه دقّة التسليم. تحريكه بعد أن انتهى
    // الأمر يعني إعادة كتابة الوعد **بعد معرفة النتيجة** — فيصير كل تسليم
    // في موعده، ويفقد المؤشّر معناه.
    assertNotTerminal(live);
    const actual = live.expectedDeliveryDate;
    // سبقَنا أحد. نخرج بلا كتابة وبلا سطر — والسطر هنا هو بيت القصيد:
    // لو كتبناه لَادّعى انتقالاً من موعدٍ لم يكن قائماً حين كتبنا.
    if (actual !== base) throw new DeliveryDateConflictError(actual);

    // أول تحديد ليس «تغييراً» فلا يُكتب بصيغته: لا موعد سابق له ولا سبب.
    // والتغيير يحمل الموعدين والسبب داخل نصّه، فالسطر يُقرأ وحده بلا
    // مقارنة بسطرٍ آخر — وهذا ما يجعل الأثر دائماً لا مشتقّاً.
    // و`actual` — لا اللقطة — هو ما نكتب فوقه، فالسطر يصف ما جرى فعلاً.
    const notes = actual
      ? deliveryDateChangeNote(actual, expectedDeliveryDate, params.reason ?? "")
      : deliveryDateSetNote(expectedDeliveryDate);

    const [updated] = await tx.update(WO)
      .set({ expectedDeliveryDate, updatedAt: new Date() })
      .where(eq(WO.id, order.id)).returning();
    const [dateRow] = await tx.insert(WH).values({
      workOrderId: order.id,
      actionType: "date_change",
      // الموعد لا يحرّك المرحلة — والطرفان متساويان توثيقاً لذلك.
      // والمرحلة من الصفّ المقفول: لو تقدّم الأمر بيننا وبين قراءتنا لَسمّى
      // السطرُ مرحلةً غادرها الأمر.
      fromStage: live.currentStage, toStage: live.currentStage,
      notes,
      performedBy: params.performedBy,
    }).returning({ id: WH.id });
    // الحدث داخل المعاملة نفسها: الموعد وسطرُه وخبرُ المريض معاً أو لا شيء.
    // ويشمل **أول تحديد** لا التغيير وحده — فمَن ينتظر جهازه يعنيه أن يعرف
    // موعده أوّلَ ما يُحدَّد، لا حين يتغيّر فقط.
    await recordDeliveryDateEvent(tx, {
      order: updated,
      expectedDeliveryDate,
      historyId: dateRow.id,
    });
    //  **وتغييرُ موعدٍ قائم ينبّه الفرعَ** (§4.gb التكملة) — بالموعدين والسبب والخبير؛ وأوّلُ تحديدٍ لا.
    if (actual) {
      await notifyDeliveryDateChanged(tx, {
        orderId: order.id, patientId: updated.patientId, branchId: updated.branchId,
        fromDate: dateStr(actual) ?? String(actual), toDate: dateStr(expectedDeliveryDate) ?? expectedDeliveryDate,
        reason: params.reason ?? null, actorUserId: params.performedBy,
      });
    }
    return updated;
  });
}

/**
 * إيقاف الأمر — **بلا مساس بالمرحلة إطلاقاً**.
 *
 * هذا هو جوهر الفصل: المريض متورّم فلا يمكن أخذ القالب ⇒ المرحلة تبقى
 * `mold` والحالة تصير `medical_hold`. المواد لم تصل ⇒ المرحلة تبقى
 * `manufacturing` والحالة `waiting_materials`. أين وصل العمل حقيقة ثابتة،
 * والتوقّف ظرف عارض فوقها.
 *
 * السبب داخلي بحت ولا يصل المريض بأي حال.
 */
export async function holdOrder(params: {
  order: ProstheticWorkOrder;
  status: string;          // إحدى حالات التوقّف الأربع
  reasonCode: string;
  note?: string | null;
  performedBy: number | null;
  /** على أيّ أساسٍ أُذِن بالكتابة — يُعاد فحصُه تحت القفل (`WriteAuthority`). */
  authority: WriteAuthority;
}): Promise<ProstheticWorkOrder> {
  const { order, status, reasonCode } = params;
  return await db.transaction(async (tx) => {
    // التوقّف لا يشترط مرحلةً بعينها، فلا يُردّ لتقدّم الأمر — لكنه يُسجَّل
    // على المرحلة **الفعلية** لا على لقطةٍ غادرها. والمنتهي لا يُوقَف.
    const live = await lockOrder(tx, order.id);
    assertWriteAuthority(live, params.authority);
    assertNotTerminal(live);
    const [updated] = await tx.update(WO)
      .set({ status, holdReasonCode: reasonCode, holdNote: params.note ?? null, updatedAt: new Date() })
      .where(eq(WO.id, order.id)).returning();
    await tx.insert(WH).values({
      workOrderId: order.id,
      actionType: "status_change",
      // نفس المرحلة على الطرفين — توثيق صريح في السجلّ أن التوقّف لم يحرّكها.
      fromStage: live.currentStage, toStage: live.currentStage,
      notes: `توقّف: ${status} — السبب: ${reasonCode}${params.note ? ` — ${params.note}` : ""}`,
      performedBy: params.performedBy,
    });
    await notifyHoldRework(tx, {
      orderId: order.id, patientId: updated.patientId, branchId: updated.branchId, kind: "hold",
      reasonCode, note: params.note ?? null, actorUserId: params.performedBy,
    });
    return updated;
  });
}

/**
 * كتابةُ سببِ توقّفٍ **قائم** — لا توقّفَ جديد ولا رجوعَ بمرحلة (مراجعة Codex
 * على ٤٠٤).
 *
 * ترحيلا ٠٤٥ و٠٤٦ تركا أوامرَ متوقّفةً **بلا سببٍ مكتوب** (غيّرا الحالةَ ولم
 * يكتبا السبب). و«توقّف / مشكلة» هو المكانُ الوحيد للعذر، لكنّ بابه
 * `holdOrder`/`reworkToStage` يُنشئ توقّفاً جديداً: و«إعادة العمل الفنّي» فيه لا
 * تُكتب إلّا برجوعٍ إلى مرحلةٍ سابقة. فأمرٌ موروثٌ في `technical_rework` —
 * **رجع فعلاً في النظام القديم** — كان يُرجَع مرّةً ثانية، ويُسجَّل له صفُّ إعادة
 * عملٍ ثانٍ، ويُكتب للمريض حدثُ مرحلة، **لمجرّد أن الخبيرَ أراد كتابةَ سببه**؛ وفي
 * أوّل المراحل لا مرحلةَ سابقة فلا يُكتب السببُ أصلاً (مُعادٌ حيّاً).
 *
 * فهذا بابُه الخاصّ: **النوعُ نوعُه والمرحلةُ مرحلتُه، ويُكتب السببُ وحده.**
 * - تحت القفل: الأمرُ ما زال متوقّفاً **بالنوع الذي رآه الخبير**، ولا سببَ
 *   مكتوباً عليه — وإلّا فقد تغيّر بين القراءة والكتابة (٤٠٩)، ولا يُكتب فوق
 *   سببٍ كتبه غيرُه.
 * - لا يمسّ الحالةَ ولا المرحلةَ ولا صفوفَ إعادة العمل، ولا حدثَ للمريض: السببُ
 *   داخليٌّ بحت كسائر أسباب التوقّف.
 * - وسطرٌ واحد في الخطّ الزمني بنوعه الخاصّ (`hold_reason`) — لا «تغيير حالة»
 *   لحالةٍ لم تتغيّر.
 */
export async function documentHoldReason(params: {
  order: ProstheticWorkOrder;
  status: string;          // نوعُ التوقّف كما رآه الخبير — يُطابَق بالصفّ المقفول
  reasonCode: string;
  note?: string | null;
  performedBy: number | null;
  /** على أيّ أساسٍ أُذِن بالكتابة — يُعاد فحصُه تحت القفل (`WriteAuthority`). */
  authority: WriteAuthority;
}): Promise<ProstheticWorkOrder> {
  const { order, status, reasonCode } = params;
  return await db.transaction(async (tx) => {
    const live = await lockOrder(tx, order.id);
    assertWriteAuthority(live, params.authority);
    assertNotTerminal(live);
    if (!isHoldStatus(live.status) || live.status !== status
        || writtenHoldExcuse(live.holdReasonCode) !== null) {
      throw new WorkOrderConflictError(live);
    }
    const [updated] = await tx.update(WO)
      .set({ holdReasonCode: reasonCode, holdNote: params.note ?? null, updatedAt: new Date() })
      .where(eq(WO.id, order.id)).returning();
    await tx.insert(WH).values({
      workOrderId: order.id,
      actionType: "hold_reason",
      fromStage: live.currentStage, toStage: live.currentStage,
      notes: `سبب التوقّف: ${live.status} — السبب: ${reasonCode}${params.note ? ` — ${params.note}` : ""}`,
      performedBy: params.performedBy,
    });
    return updated;
  });
}

/**
 * إلغاء التوقّف: الحالة تعود `active`، والمرحلة **كما هي**.
 *
 * **والعذرُ يبقى** (قرارُ المالك ٢٠٢٦-٠٩-٢٤): كان الاستئنافُ يُفرغ سببَ
 * التوقّف، فأمرٌ تأخّر لأن المادّة لم تصل ثمّ وصلت يعود أحمرَ «بدون عذر»
 * لحظةَ استئناف العمل عليه — وهو بعينه ما اشتكى منه المالكُ في أمر «وهج».
 * فالسببُ المكتوبُ من «توقّف / مشكلة» يبقى عذرَ التأخير حتى يُسلَّم الأمرُ
 * أو يُلغى أو يُكتب سببٌ أحدث. و«أهو متوقّفٌ الآن؟» تقوله `status` وحدها.
 */
export async function resumeOrder(params: {
  order: ProstheticWorkOrder;
  note?: string | null;
  performedBy: number | null;
  /** على أيّ أساسٍ أُذِن بالكتابة — يُعاد فحصُه تحت القفل (`WriteAuthority`). */
  authority: WriteAuthority;
}): Promise<ProstheticWorkOrder> {
  const { order } = params;
  return await db.transaction(async (tx) => {
    // استئنافٌ لأمرٍ استُؤنف أو انتهى بعد قراءتنا ليس استئنافاً — والحكم
    // من الصفّ المقفول لا من حارس المسار الذي قرأ قبل القفل.
    const live = await lockOrder(tx, order.id);
    assertWriteAuthority(live, params.authority);
    assertNotTerminal(live);
    if (live.status === "active") throw new WorkOrderConflictError(live);
    const [updated] = await tx.update(WO)
      .set({ status: "active", updatedAt: new Date() })
      .where(eq(WO.id, order.id)).returning();
    await tx.insert(WH).values({
      workOrderId: order.id,
      actionType: "status_change",
      fromStage: live.currentStage, toStage: live.currentStage,
      notes: `استئناف العمل${params.note ? ` — ${params.note}` : ""}`,
      performedBy: params.performedBy,
    });
    return updated;
  });
}

// ══ القالبُ الاختباري (ترحيل ٠٩٧، §4.bz) ════════════════════════════════════
//  الخبيرُ يسلّمه فيتوقّف الأمرُ «بانتظار المريض» بسببه ومعه موعدُ النهائي — **لا تسليمَ ولا إغلاق**: المرحلةُ
//  «جاهز للتجربة والتسليم» كما هي، والحلقةُ في التصنيع، والعذرُ المكتوب يجعل تأخّرَه أصفر. والاستعلاماتُ تتّصل
//  وتسجّل موعداً جديداً، وحين يعود المريضُ يعود الأمرُ نفسُه نشطاً إلى خبيره. ويتكرّر ما شاء الخبير.

/** الأمرُ مقفولاً بما تحتاجه أبوابُ القالب الاختباري — والحكمُ منه لا من اللقطة. */
async function lockTrialOrder(tx: any, orderId: number) {
  const r = await tx.execute(sql`
    SELECT id, patient_id, branch_id, expert_user_id, service_type, purpose, status, current_stage,
           hold_reason_code, device_episode_id, trial_socket_count, trial_final_date::text AS trial_final_date
      FROM prosthetic_work_orders WHERE id = ${orderId} FOR UPDATE`);
  const o = (r.rows ?? [])[0] as any;
  if (!o) return null;
  return {
    id: Number(o.id), patientId: Number(o.patient_id), branchId: Number(o.branch_id), expertUserId: Number(o.expert_user_id),
    serviceType: String(o.service_type), purpose: String(o.purpose), status: String(o.status), currentStage: String(o.current_stage),
    holdReasonCode: o.hold_reason_code ?? null, deviceEpisodeId: o.device_episode_id == null ? null : Number(o.device_episode_id),
    trialSocketCount: Number(o.trial_socket_count ?? 0), trialFinalDate: o.trial_final_date ?? null,
  };
}

/** الخبيرُ سلّم قالباً اختبارياً: توقّفٌ بانتظار المريض بسببه، وموعدُ النهائي، وزيارةُ حضور، ورسالةٌ للمريض. */
export async function deliverTrialSocket(params: {
  order: ProstheticWorkOrder; authority: WriteAuthority; finalDate: string; note: string | null; performedBy: number | null;
}): Promise<ProstheticWorkOrder> {
  return await db.transaction(async (tx) => {
    const live = await lockOrder(tx, params.order.id);
    assertWriteAuthority(live, params.authority);
    assertNotTerminal(live);
    const o = (await lockTrialOrder(tx, params.order.id))!;
    if (!canDeliverTrialSocket(o)) throw new WorkOrderConflictError(live);
    const count = o.trialSocketCount + 1;
    const [updated] = await tx.update(WO).set({
      status: "waiting_patient", holdReasonCode: TRIAL_SOCKET_REASON, holdNote: params.note,
      trialSocketCount: count, trialFinalDate: params.finalDate, trialDeliveredAt: new Date(),
      trialLastCallAt: null, trialLastCallNote: null, updatedAt: new Date(),
    }).where(eq(WO.id, o.id)).returning();
    const [row] = await tx.insert(WH).values({
      workOrderId: o.id, actionType: "trial_socket",
      fromStage: live.currentStage, toStage: live.currentStage,
      notes: `تسليم قالب اختباري (المرّة ${count}) — موعد القالب النهائي ${params.finalDate}${params.note ? ` — ${params.note}` : ""}`,
      performedBy: params.performedBy,
    }).returning({ id: WH.id });
    await recordAttendanceVisitTx(tx, {
      patientId: o.patientId, serviceType: o.serviceType, branchId: o.branchId, deviceEpisodeId: o.deviceEpisodeId,
      reason: ATTENDANCE_REASONS.trialSocket, notes: params.note, createdBy: params.performedBy,
    });
    await recordTrialSocketEvent(tx, { order: updated, finalDate: params.finalDate, historyId: row.id });
    return updated;
  });
}

export class TrialNotAwaitingError extends Error {
  constructor() { super("work order is not awaiting the final socket"); this.name = "TrialNotAwaitingError"; }
}

/** **عاد المريضُ للقالب النهائي** — من الاستعلامات: الأمرُ نفسُه نشطٌ لخبيره، وزيارةُ حضور، وتنبيهُ الخبير. */
export async function returnFromTrial(params: {
  orderId: number; actingBranchId: number | null; performedBy: number | null;
}): Promise<ProstheticWorkOrder> {
  return await db.transaction(async (tx) => {
    const o = await lockTrialOrder(tx, params.orderId);
    if (!o || !isTrialAwaiting(o)) throw new TrialNotAwaitingError();
    //  العذرُ يبقى (قرارُ المالك ٢٠٢٦-٠٩-٢٤ كالاستئناف) — والموعدُ يبقى تاريخاً؛ «الانتظار» تقوله الحالةُ وحدها.
    const [updated] = await tx.update(WO).set({ status: "active", updatedAt: new Date() })
      .where(eq(WO.id, o.id)).returning();
    await tx.insert(WH).values({
      workOrderId: o.id, actionType: "trial_return",
      fromStage: o.currentStage, toStage: o.currentStage,
      notes: "عاد المريض للقالب النهائي — سجّلته الاستعلامات",
      performedBy: params.performedBy,
    });
    await recordAttendanceVisitTx(tx, {
      patientId: o.patientId, serviceType: o.serviceType, branchId: params.actingBranchId ?? o.branchId,
      deviceEpisodeId: o.deviceEpisodeId, reason: ATTENDANCE_REASONS.trialReturn, createdBy: params.performedBy,
    });
    await notifyTrialReturn(tx, {
      orderId: o.id, patientId: o.patientId, branchId: params.actingBranchId ?? o.branchId,
      expertUserId: o.expertUserId, actorUserId: params.performedBy,
    });
    return updated;
  });
}

/** **اتّصلت الاستعلاماتُ بالمريض** — نتيجتُه وموعدٌ جديد للقالب النهائي (قد يكون الموعدَ نفسَه). */
export async function recordTrialCall(params: {
  orderId: number; note: string; nextDate: string; performedBy: number | null;
}): Promise<ProstheticWorkOrder> {
  return await db.transaction(async (tx) => {
    const o = await lockTrialOrder(tx, params.orderId);
    if (!o || !isTrialAwaiting(o)) throw new TrialNotAwaitingError();
    const [updated] = await tx.update(WO).set({
      trialFinalDate: params.nextDate, trialLastCallAt: new Date(), trialLastCallNote: params.note, updatedAt: new Date(),
    }).where(eq(WO.id, o.id)).returning();
    await tx.insert(WH).values({
      workOrderId: o.id, actionType: "trial_call",
      fromStage: o.currentStage, toStage: o.currentStage,
      notes: `اتصال الاستعلامات: ${params.note} — موعد القالب النهائي ${params.nextDate}`
        + (o.trialFinalDate && o.trialFinalDate !== params.nextDate ? ` (كان ${o.trialFinalDate})` : ""),
      performedBy: params.performedBy,
    });
    return updated;
  });
}

export interface TrialAwaitingRow {
  orderId: number; patientId: number; patientName: string; patientCode: string | null; phone: string | null;
  branchId: number; branchName: string | null; expertName: string | null;
  trialSocketCount: number; trialFinalDate: string; trialDeliveredAt: string | null;
  lastCallAt: string | null; lastCallNote: string | null; callState: TrialCallState;
}

/** **مَن ينتظر القالبَ النهائي** — في الفروع المعطاة (`null` = الكلّ)، ومَن يُطلَب الاتصال به اليوم أوّلاً. */
export async function listTrialAwaiting(branchIds: number[] | null, now: Date = new Date()): Promise<TrialAwaitingRow[]> {
  if (branchIds && branchIds.length === 0) return [];
  const r = await db.execute(sql`
    SELECT w.id, w.patient_id, p.name AS patient_name, p.patient_code, p.phone, w.branch_id, b.name AS branch_name,
           su.display_name AS expert_name, w.trial_socket_count, w.trial_final_date::text AS trial_final_date,
           w.trial_delivered_at, w.trial_last_call_at, w.trial_last_call_note,
           to_char((w.trial_last_call_at AT TIME ZONE 'Asia/Baghdad')::date, 'YYYY-MM-DD') AS last_call_day
      FROM prosthetic_work_orders w
      JOIN patients p ON p.id = w.patient_id AND p.deleted_at IS NULL
      LEFT JOIN branches b ON b.id = w.branch_id
      LEFT JOIN system_users su ON su.id = w.expert_user_id
     WHERE w.status = 'waiting_patient' AND w.hold_reason_code = ${TRIAL_SOCKET_REASON}
       ${branchIds ? sql`AND w.branch_id = ANY(${`{${branchIds.map((n) => Math.trunc(Number(n))).filter(Number.isFinite).join(",")}}`}::int[])` : sql``}
     ORDER BY w.trial_final_date, w.id`);
  const today = baghdadTodayYmd(now);
  const rows: TrialAwaitingRow[] = (r.rows as any[]).map((x) => ({
    orderId: Number(x.id), patientId: Number(x.patient_id), patientName: String(x.patient_name ?? ""),
    patientCode: x.patient_code ?? null, phone: x.phone ?? null,
    branchId: Number(x.branch_id), branchName: x.branch_name ?? null, expertName: x.expert_name ?? null,
    trialSocketCount: Number(x.trial_socket_count ?? 0), trialFinalDate: String(x.trial_final_date),
    trialDeliveredAt: x.trial_delivered_at ? new Date(x.trial_delivered_at).toISOString() : null,
    lastCallAt: x.trial_last_call_at ? new Date(x.trial_last_call_at).toISOString() : null,
    lastCallNote: x.trial_last_call_note ?? null,
    callState: trialCallState(String(x.trial_final_date), x.last_call_day ?? null, today),
  }));
  //  مَن يُطلَب الاتصال به أوّلاً، ثمّ الأقربُ موعداً.
  return rows.sort((a, b) => Number(b.callState !== null) - Number(a.callState !== null));
}

/**
 * إعادة عمل فني — المسار **الوحيد** للرجوع بمرحلة إلى الخلف.
 *
 * ثلاثة آثار في معاملة واحدة: المرحلة ترجع، والحالة تصير `technical_rework`
 * بسببها، وصفّ في `prosthetic_rework_events` يحفظ ما جرى. والسجلّ يوثّق
 * الرجوع صراحةً `fromStage → toStage`.
 *
 * وللمريض لا شيء من هذا: يرى المرحلة الجديدة فقط، بلا كلمة عن إعادة عمل
 * ولا سبب ولا خطأ.
 */
export async function reworkToStage(params: {
  order: ProstheticWorkOrder;
  returnToStage: string;
  reasonCode: string;
  note?: string | null;
  performedBy: number | null;
  /** على أيّ أساسٍ أُذِن بالكتابة — يُعاد فحصُه تحت القفل (`WriteAuthority`). */
  authority: WriteAuthority;
}): Promise<ProstheticWorkOrder> {
  const { order, returnToStage, reasonCode } = params;
  return await db.transaction(async (tx) => {
    // مرحلة الرجوع صُودق عليها في المسار مقابل المرحلة **وقت القراءة**.
    // فلو تقدّم الأمر بعدها لَصار «الرجوع» قفزاً إلى الأمام بمصادقةٍ باطلة،
    // ولَكذب `stageWhenDetected` على المرحلة التي اكتُشف فيها العطب.
    const live = await lockOrder(tx, order.id);
    assertWriteAuthority(live, params.authority);
    assertNotTerminal(live);
    if (live.currentStage !== order.currentStage) throw new WorkOrderConflictError(live);

    await tx.insert(RW).values({
      workOrderId: order.id,
      reworkType: REWORK_TYPE,
      reasonCode,
      reasonDetails: params.note ?? null,
      stageWhenDetected: live.currentStage,
      createdBy: params.performedBy,
    });
    const [updated] = await tx.update(WO)
      .set({
        currentStage: returnToStage,
        status: "technical_rework",
        holdReasonCode: reasonCode,
        holdNote: params.note ?? null,
        updatedAt: new Date(),
      })
      .where(eq(WO.id, order.id)).returning();
    const [back] = await tx.insert(WH).values({
      workOrderId: order.id,
      actionType: "rework",
      fromStage: live.currentStage, toStage: returnToStage,
      notes: `إعادة عمل فني — رجوع من ${live.currentStage} إلى ${returnToStage} — السبب: ${reasonCode}${params.note ? ` — ${params.note}` : ""}`,
      performedBy: params.performedBy,
    }).returning({ id: WH.id });

    // **بيت القصيد في هذه المرحلة كلّها.** السجلّ الداخلي أعلاه يحمل السبب
    // ونوع إعادة العمل والمرحلة التي رجع منها. وحدث المريض لا يحمل منها
    // شيئاً: مرحلةٌ مجرّدة، فيرى أين هو الآن ولا يُشرَح له لماذا رجع.
    await recordStageEvent(tx, {
      order: updated, stage: returnToStage, historyId: back.id,
    });
    await notifyHoldRework(tx, {
      orderId: order.id, patientId: updated.patientId, branchId: updated.branchId, kind: "rework",
      reasonCode, note: params.note ?? null, actorUserId: params.performedBy,
    });
    return updated;
  });
}

/** إلغاء الأمر — القرار الإداري الوحيد الذي ينهي أمراً بلا تسليم. */
export async function cancelOrder(params: {
  order: ProstheticWorkOrder;
  note?: string | null;
  performedBy: number | null;
  /** على أيّ أساسٍ أُذِن بالكتابة — يُعاد فحصُه تحت القفل (`WriteAuthority`). */
  authority: WriteAuthority;
}): Promise<ProstheticWorkOrder> {
  const { order } = params;
  return await db.transaction(async (tx) => {
    // إلغاءٌ لأمرٍ أُلغي بعد قراءتنا ليس إلغاءً — والمكتملُ ليس محلّاً
    // للإلغاء أصلاً: جهازٌ سُلِّم لا يُلغى أمرُه بأثر رجعي، وإلا مُحيت
    // نتيجته من الأرقام. والمرحلة من الصفّ المقفول.
    const live = await lockOrder(tx, order.id);
    assertWriteAuthority(live, params.authority);
    assertNotTerminal(live);
    //  **وطلبُ الخبير المعلَّق يُقرأ تحت القفل** (§4.gd): الموافقةُ عليه إلغاءٌ بسببه ومَن طلبه، فيُكتبان في السطر ويُمحى الطلب.
    const pending = await readCancelRequest(tx, order.id);
    const note = (params.note ?? "").trim() || pending?.note || null;
    const cancelledAt = new Date();
    const [updated] = await tx.update(WO)
      .set({
        status: "cancelled", holdReasonCode: null, holdNote: null, updatedAt: cancelledAt,
        cancelRequestedAt: null, cancelRequestedBy: null, cancelRequestNote: null,
      })
      .where(eq(WO.id, order.id)).returning();

    // والإلغاء كذلك — بالختم نفسه. والسبب هو ملاحظة الإلغاء إن كتبها
    // المدير، وإلّا يبقى فارغاً: لا يُشتقّ سببٌ من نصٍّ لم يُكتب له.
    // ولا عكسٌ مالي هنا — تصحيح الحساب قرارٌ تجاري صريح لا أثرٌ جانبي.
    await syncEpisodeToOrderTerminalState(tx, updated, {
      status: "cancelled", at: cancelledAt,
      reason: note,
      actor: { userId: params.performedBy, userName: null },
    });

    const byRequest = pending ? ` — بموافقةٍ على طلب ${pending.byName ?? "الخبير"}` : "";
    await tx.insert(WH).values({
      workOrderId: order.id,
      actionType: "status_change",
      fromStage: live.currentStage, toStage: live.currentStage,
      notes: `إلغاء الأمر${byRequest}${note ? ` — ${note}` : ""}`,
      performedBy: params.performedBy,
    });
    return updated;
  });
}

// ══ **طلبُ الإلغاء وموافقةُ المدير** (ترحيل ١٩٤، §4.gd — قولُ المالك ٢٠٢٦-١١-٠٨: «ممكن أن يلغي لكن بمصادقة المدير») ══
//  الخبيرُ يطلب بسببه والأمرُ يبقى قائماً كما هو (لا تتغيّر حالتُه ولا مرحلتُه)، فيصل المديرَ والمسؤولَ تنبيهٌ؛ والموافقةُ هي `cancelOrder`
//  نفسُها تقرأ الطلبَ وتمحوه، والرفضُ يمحوه بسطرٍ في الخطّ الزمني. وطالبُه يسحبه ما دام معلَّقاً.

/** أعمدةُ طلب الإلغاء فارغةً — لكلّ بابٍ يُنهي الطلبَ بلا قرار (التسليم، إنجازُ الصيانة، الإبطالُ الإداريّ). */
const CLEARED_CANCEL_REQUEST = { cancelRequestedAt: null, cancelRequestedBy: null, cancelRequestNote: null } as const;

/** سطرُ «سقوط طلب الإلغاء» — الطلبُ لم يُقبل ولم يُرفض، بل انتهى الأمرُ قبل الردّ عليه. */
async function insertCancelRequestLapsed(tx: any, orderId: number, stage: string | null, why: string, performedBy: number | null) {
  await tx.insert(WH).values({
    workOrderId: orderId, actionType: "cancel_request_lapsed",
    fromStage: stage, toStage: stage,
    notes: `سقط طلبُ الإلغاء المعلَّق ${why} قبل الردّ عليه`,
    performedBy,
  });
}

export class CancelRequestError extends Error {
  constructor(message: string, public readonly status = 409) { super(message); }
}

async function readCancelRequest(tx: any, orderId: number): Promise<{ at: Date; byUserId: number | null; byName: string | null; note: string | null } | null> {
  const r = await tx.execute(sql`
    SELECT wo.cancel_requested_at AS at, wo.cancel_requested_by AS by_user_id, wo.cancel_request_note AS note, u.display_name AS by_name
      FROM prosthetic_work_orders wo LEFT JOIN system_users u ON u.id = wo.cancel_requested_by
     WHERE wo.id = ${orderId}`);
  const row = (r.rows ?? [])[0] as any;
  if (!row || !row.at) return null;
  return { at: row.at, byUserId: row.by_user_id ?? null, byName: row.by_name ?? null, note: row.note ?? null };
}

/** الخبيرُ (أو كلُّ مَن يكتب على الأمر) يطلب إلغاءَه بسببٍ مكتوب — والأمرُ يبقى قائماً حتى يُقرَّر. */
export async function requestOrderCancel(params: {
  order: ProstheticWorkOrder; note: string; performedBy: number | null; authority: WriteAuthority;
}): Promise<ProstheticWorkOrder> {
  const note = params.note.trim();
  if (!note) throw new CancelRequestError("اكتب سبب طلب الإلغاء", 400);
  return await db.transaction(async (tx) => {
    const live = await lockOrder(tx, params.order.id);
    assertWriteAuthority(live, params.authority);
    assertNotTerminal(live);
    if (await readCancelRequest(tx, params.order.id)) throw new CancelRequestError("على هذا الأمر طلبُ إلغاءٍ ينتظر قرار المدير");
    const [updated] = await tx.update(WO)
      .set({ cancelRequestedAt: new Date(), cancelRequestedBy: params.performedBy, cancelRequestNote: note, updatedAt: new Date() })
      .where(eq(WO.id, params.order.id)).returning();
    await tx.insert(WH).values({
      workOrderId: params.order.id, actionType: "cancel_request",
      fromStage: live.currentStage, toStage: live.currentStage,
      notes: `طلب إلغاء الأمر — ${note} (بانتظار موافقة المدير أو المسؤول)`,
      performedBy: params.performedBy,
    });
    await notifyCancelRequest(tx, {
      orderId: params.order.id, patientId: updated.patientId, branchId: updated.branchId,
      note, actorUserId: params.performedBy,
    });
    return updated;
  });
}

/** المديرُ أو المسؤولُ يرفض الطلب (`withdraw: false`)، أو طالبُه يسحبه (`withdraw: true`) — والأمرُ كما كان. */
export async function clearOrderCancelRequest(params: {
  order: ProstheticWorkOrder; note?: string | null; performedBy: number | null; withdraw: boolean;
}): Promise<ProstheticWorkOrder> {
  return await db.transaction(async (tx) => {
    const live = await lockOrder(tx, params.order.id);
    assertNotTerminal(live);
    const pending = await readCancelRequest(tx, params.order.id);
    if (!pending) throw new CancelRequestError("لا طلبَ إلغاءٍ معلَّق على هذا الأمر");
    if (params.withdraw && pending.byUserId !== params.performedBy) throw new CancelRequestError("يسحب الطلبَ صاحبُه وحده", 403);
    const [updated] = await tx.update(WO)
      .set({ cancelRequestedAt: null, cancelRequestedBy: null, cancelRequestNote: null, updatedAt: new Date() })
      .where(eq(WO.id, params.order.id)).returning();
    const note = (params.note ?? "").trim();
    await tx.insert(WH).values({
      workOrderId: params.order.id, actionType: params.withdraw ? "cancel_request_withdrawn" : "cancel_request_rejected",
      fromStage: live.currentStage, toStage: live.currentStage,
      notes: params.withdraw
        ? "سحب طلب الإلغاء — الأمر مستمرّ"
        : `رُفض طلب الإلغاء${pending.byName ? ` (طلبه ${pending.byName})` : ""} — الأمر مستمرّ${note ? ` — ${note}` : ""}`,
      performedBy: params.performedBy,
    });
    return updated;
  });
}

/**
 * **إعادةُ فتح أمرٍ ملغى** — للمسؤول وحده (§4.gd، واقعةُ قحطان ياسين علوان).
 *
 * الإلغاءُ لا يحرّك المرحلة، فالأمرُ يعود نشطاً **في مرحلته نفسِها وبخبيره نفسِه**، وحلقةُ جهازه الملغاةُ معه تعود «قيد التصنيع» — فيعود
 * سعرُها إلى كلفة المريض كما كان، والدفعاتُ لم تُمسّ أصلاً (الإلغاءُ لا يعكس مالاً). ولا يُعاد فتحُ ما أبطله تصحيحٌ إداريّ (له عكسُه الماليّ
 * الخاصّ)، ولا ما أُغلقت حالتُه، ولا ما قام بعده أمرٌ نشطٌ للجهاز نفسِه.
 */
export async function reopenCancelledOrder(params: {
  orderId: number; reason: string; performedBy: number | null;
  /** يومُ الإسناد بعد الفتح (YYYY-MM-DD) — غيابُه أو مساواتُه للحاليّ = التاريخُ الأصليّ كما هو. */
  assignmentDay?: string | null;
}): Promise<ProstheticWorkOrder> {
  const reason = params.reason.trim();
  if (!reason) throw new CancelRequestError("اكتب سبب إعادة الفتح", 400);
  return await db.transaction(async (tx) => {
    const live = await lockOrder(tx, params.orderId);
    if (live.status !== "cancelled") throw new CancelRequestError("الأمر ليس ملغى");
    const [row] = await tx.select().from(WO).where(eq(WO.id, params.orderId));
    if (row.adminVoidReversalId) {
      throw new CancelRequestError("أُلغي هذا الأمر بتصحيحٍ إداري عكس مالَه — لا يُعاد فتحُه من هنا");
    }
    let episodeRestore = false;
    if (row.deviceEpisodeId && row.purpose === "initial_build") {
      const ep = await tx.execute(sql`
        SELECT e.status, e.admin_void_reversal_id, pc.status AS case_status
          FROM patient_device_episodes e LEFT JOIN patient_cases pc ON pc.id = e.case_id
         WHERE e.id = ${row.deviceEpisodeId}`);
      const e = (ep.rows ?? [])[0] as any;
      if (e?.admin_void_reversal_id) throw new CancelRequestError("أُبطل جهازُ هذا الأمر بتصحيحٍ إداري — لا يُعاد فتحُه من هنا");
      if (e?.case_status === "closed") throw new CancelRequestError("حالةُ المريض لهذا القسم مغلقة — أعِد فتحها أوّلاً");
      episodeRestore = e?.status === "cancelled";
    }
    if (row.purpose === "initial_build" && await hasOpenOrderTx(tx, {
      patientId: row.patientId, serviceType: row.serviceType, purpose: "initial_build", deviceEpisodeId: row.deviceEpisodeId ?? null,
    })) {
      throw new CancelRequestError("لهذا الجهاز أمرُ تصنيعٍ آخر قيد العمل — لا يُفتح أمران له");
    }
    const [updated] = await tx.update(WO)
      .set({
        status: "active", holdReasonCode: null, holdNote: null,
        cancelRequestedAt: null, cancelRequestedBy: null, cancelRequestNote: null, updatedAt: new Date(),
      })
      .where(eq(WO.id, params.orderId)).returning();
    if (episodeRestore) await restoreEpisodeForReopenedOrder(tx, row.deviceEpisodeId!);
    await tx.insert(WH).values({
      workOrderId: params.orderId, actionType: "reopened",
      fromStage: live.currentStage, toStage: live.currentStage,
      notes: `إعادة فتح الأمر بعد إلغائه — ${reason}`,
      performedBy: params.performedBy,
    });
    //  **وبتاريخ إسنادٍ يختاره المسؤول** (طلبُ المالك): يتحرّك تاريخُ الإسناد وحده (`created_at` الأمر — ما تقيس به «راكدة» والتأخّر)،
    //  وسطرُ «إنشاء الأمر» يبقى بيومه الحقيقيّ — فالخطُّ الزمنيّ يقول: أُنشئ ٥ آب، أُلغي، أُعيد فتحُه وأُسند من جديد يومَ كذا.
    const currentDay = baghdadDay(row.createdAt);
    const day = (params.assignmentDay ?? "").trim();
    if (day && day !== currentDay) {
      const [pt] = await tx.select({ createdAt: patients.createdAt }).from(patients).where(eq(patients.id, row.patientId));
      const err = reopenAssignmentDayError({
        newDay: day, today: baghdadTodayYmd(), patientRegisteredDay: pt?.createdAt ? baghdadDay(pt.createdAt) : null,
      });
      if (err) throw new CancelRequestError(err, 400);
      //  اليومُ هو اليوم ⟵ اللحظةُ الآن؛ ويومٌ مضى ⟵ ساعةُ الإسناد الأصلية في ذلك اليوم.
      const timeOfDay = new Date(row.createdAt).toLocaleTimeString("en-GB", { timeZone: "Asia/Baghdad", hour12: false });
      const newAt = day === baghdadTodayYmd() ? new Date() : new Date(`${day}T${timeOfDay}+03:00`);
      const [moved] = await tx.update(WO).set({ createdAt: newAt, updatedAt: new Date() })
        .where(eq(WO.id, params.orderId)).returning();
      await tx.insert(WH).values({
        workOrderId: params.orderId, actionType: ASSIGNMENT_DATE_ACTION, fromStage: null, toStage: null,
        notes: assignmentDateNote(currentDay, day, `إعادة فتح الأمر — ${reason}`), performedBy: params.performedBy,
      });
      return moved;
    }
    return updated;
  });
}

/**
 * **إبطالُ أمرٍ إدارياً** (ترحيل ٠٦٤) — داخل معاملة المُصحِّح، بلا حُرّاسه.
 *
 * ══ ولماذا ليست `cancelOrder` ═══════════════════════════════════════════
 * تلك بابُ التصنيع الطبيعيّ: تفتح معاملتَها، وترفض المنتهيَ
 * (`assertNotTerminal`)، وتُزامن الحلقةَ إلى حالةٍ طرفيّة. وثلاثتُها لا
 * تصلح هنا — **والباب الطبيعيُّ يبقى بحُرّاسه كما هو**.
 *
 *   ① التصحيحُ الإداريّ جزءٌ من معاملةٍ أكبر تعكس مالاً وتُقاعد متابعةً
 *     وتُلغي معاينة. فمعاملةٌ ثانية تكسر ذرّيةَ الفعل الواحد.
 *   ② والمالكُ يجب أن يصحّح **حتى أمراً اكتمل**: منعُه هو الحبسُ الذي وُلد
 *     هذا الباب لأجل رفعه.
 *   ③ والحلقةُ يتولّاها المُصحِّح بقواعده هو — فحلقةٌ مسلَّمة تبقى مسلَّمة.
 *
 * ══ وما لا يُمَسّ إطلاقاً ════════════════════════════════════════════════
 * **سجلُّ المراحل، والمواد، والخبير، وأحداثُ إعادة العمل، ومواعيدُ التسليم،
 * وختمُ الاكتمال.** أمرٌ اكتمل يبقى `completed` بختمه ويخرج من السلطة
 * التجارية بالوسم وحده — فلا يُقال إن جهازاً سُلِّم لم يُسلَّم. وأمرٌ لم
 * ينتهِ يأخذ الوسمَ و`cancelled` معاً: تلك حالتُه الصحيحة فعلاً.
 *
 * ويُلحَق **سطرُ تاريخٍ صريح** يقول إنه بطل إدارياً ولماذا — فمن يقرأ
 * الأمرَ بعد سنة يجد الروايةَ في مكانها لا في جدولٍ آخر.
 */
export async function voidOrderAdministratively(
  tx: any,
  params: {
    orderId: number;
    reversalId: number;
    reason: string;
    performedBy: number | null;
  },
): Promise<{ wasTerminal: boolean; status: string; currentStage: string | null }> {
  const live = await lockOrder(tx, params.orderId);
  const wasTerminal = live.status === "completed" || live.status === "cancelled";
  await tx.update(WO)
    .set({
      //  المنتهي يبقى على حالته — الوسمُ وحده يرفع سلطتَه.
      ...(wasTerminal ? {} : { status: "cancelled", holdReasonCode: null, holdNote: null }),
      //  والإبطالُ الإداريّ يُنهي سلطةَ الأمر — فطلبُ إلغاءٍ معلَّقٌ عليه يسقط معه (كالتسليم في `advanceOrder`).
      ...CLEARED_CANCEL_REQUEST,
      adminVoidReversalId: params.reversalId,
      updatedAt: new Date(),
    })
    .where(eq(WO.id, params.orderId));
  await tx.insert(WH).values({
    workOrderId: params.orderId,
    actionType: "status_change",
    fromStage: live.currentStage, toStage: live.currentStage,
    notes: `إلغاء إداري للعملية — ${params.reason}`
      + (wasTerminal ? " (بقي سجل التنفيذ والتسليم كما هو)" : ""),
    performedBy: params.performedBy,
  });
  if (live.cancelRequestedAt != null) {
    await insertCancelRequestLapsed(tx, params.orderId, live.currentStage, "بالإلغاء الإداريّ للعملية", params.performedBy);
  }
  return { wasTerminal, status: live.status, currentStage: live.currentStage };
}

/**
 * **إعادةُ إسناد الخبير — الكاتبُ القانونيّ، داخل معاملة المُستدعي.**
 *
 * انقسمت عن `reassignExpert` بنفس نمط `startDeviceEpisodeTx` بحرفه (٤.ك):
 * الغلافُ يفتح معاملتَه، وهذه تنضمّ إلى معاملةٍ قائمة. فإتاحةُ الملفّ لفرعٍ
 * إضافيّ تُغيّر خبيرَ عمليةٍ **بالكاتب عينه** — لا `UPDATE` ثانٍ بملاحظةٍ
 * منزلية الصنع، فسطرُ `reassigned` وتسميةُ الخبيرين تبقى واحدة أينما وقع
 * التحويل.
 *
 * **والهويّةُ المتوقَّعة تُقارَن بالصفّ المقفول**: `expectedExpertUserId` هو ما
 * قرأه المُستدعي، فلو حوّله غيرُنا بين القراءة والقفل رُدّ التعارضُ ولم
 * يُسمَّ في السطر خبيرٌ لم يكن مسنَداً.
 */
export async function reassignExpertTx(
  tx: any,
  params: {
    orderId: number;
    expectedExpertUserId: number;
    serviceType: string;
    purpose?: string | null;
    newExpertUserId: number;
    reason: string;
    performedBy: number | null;
    /**
     * قاعدة الاستقبال: لا تحويل بعد بدء العمل. يفحصها المسار قبل القفل،
     * فتُعاد هنا على الصفّ المقفول — وإلا مرّ تحويلٌ بعد تقدّمٍ متزامن.
     */
    requireNotStarted?: boolean;
  },
): Promise<ProstheticWorkOrder> {
  const live = await lockOrder(tx, params.orderId);
  assertNotTerminal(live);
  // الخبير السابق يُقرأ من الصفّ المقفول: لو حوّله غيرُنا بيننا وبين
  // قراءتنا لَسمّى سطرُنا خبيراً لم يكن مسنَداً حين حوّلنا.
  if (live.expertUserId !== params.expectedExpertUserId) throw new WorkOrderConflictError(live);
  if (params.requireNotStarted
      && (live.currentStage !== firstStageFor(params.serviceType, params.purpose) || !!live.startedAt)) {
    throw new WorkOrderConflictError(live);
  }
  //  §4.jt/§4.ju — الخبيرُ المحجوزُ إسنادُه (ينتظر اعتماد سقف المتأخرين) لم يستلم الأمرَ قطّ:
  //  يُقرأ تحت قفل الأمر قبل أن يُسقطه `holdAssignmentIfOverCapTx`، فلا «حُوِّل منك» عنده
  //  ولا «استلمه من» باسمه عند الجديد ولا «سُحب منك» يصله — كما يفعل `rejectLateCap`.
  const prevHeld = (await tx.execute(sql`SELECT 1 FROM expert_late_cap_requests
     WHERE work_order_id = ${params.orderId} AND kind = 'assign' AND status = 'pending'
       AND expert_user_id = ${live.expertUserId} LIMIT 1`)).rows.length > 0;
  const fromExpert = prevHeld ? null : live.expertUserId;
  const [updated] = await tx.update(WO)
    .set({ expertUserId: params.newExpertUserId, updatedAt: new Date() })
    .where(eq(WO.id, params.orderId)).returning();
  await tx.insert(WH).values({
    workOrderId: params.orderId,
    actionType: "reassigned",
    fromStage: live.currentStage, toStage: live.currentStage,
    notes: `تحويل من الخبير ${await expertNameOf(tx, live.expertUserId)} إلى ${await expertNameOf(tx, params.newExpertUserId)} — السبب: ${params.reason}`,
    performedBy: params.performedBy,
    //  §4.ju — الخبيران بالمعرّف: «حُوِّل منك» عند القديم و«استلمه من» عند الجديد.
    fromExpertUserId: fromExpert, toExpertUserId: params.newExpertUserId,
  });
  //  §4.jt — التحويلُ إلى خبيرٍ فوق حدّ المتأخرين ينتظر المالك (وتحويلٌ جديد يُسقط طلباً معلَّقاً قبله).
  await holdAssignmentIfOverCapTx(tx, { orderId: params.orderId, expertUserId: params.newExpertUserId, previousExpertUserId: live.expertUserId, actorUserId: params.performedBy });
  //  **تنبيهُ الخبيرين** (§4.by، وقرارُ المالك): الجديدُ «حُوِّل إليك»، والسابقُ «سُحب منك».
  await notifyOrderReassigned(tx, {
    orderId: params.orderId, patientId: updated.patientId, branchId: updated.branchId,
    oldExpertUserId: fromExpert, newExpertUserId: params.newExpertUserId,
    reason: params.reason, actorUserId: params.performedBy,
  });
  return updated;
}

export async function reassignExpert(params: {
  order: ProstheticWorkOrder;
  newExpertUserId: number;
  reason: string;
  performedBy: number | null;
  /**
   * قاعدة الاستقبال: لا تحويل بعد بدء العمل. يفحصها المسار قبل القفل،
   * فتُعاد هنا على الصفّ المقفول — وإلا مرّ تحويلٌ بعد تقدّمٍ متزامن.
   */
  requireNotStarted?: boolean;
}): Promise<ProstheticWorkOrder> {
  const { order } = params;
  return await db.transaction(async (tx) => reassignExpertTx(tx, {
    orderId: order.id,
    expectedExpertUserId: order.expertUserId,
    serviceType: order.serviceType,
    purpose: order.purpose,
    newExpertUserId: params.newExpertUserId,
    reason: params.reason,
    performedBy: params.performedBy,
    requireNotStarted: params.requireNotStarted,
  }));
}

// ---- patient-page summary card (authorized non-expert users) -----------------

export async function getActiveOrderSummaryForPatient(patientId: number) {
  const [row] = await db
    .select({
      id: WO.id, serviceType: WO.serviceType, purpose: WO.purpose, status: WO.status, currentStage: WO.currentStage,
      startedAt: WO.startedAt, expectedDeliveryDate: WO.expectedDeliveryDate,
      completedAt: WO.completedAt, finalResult: WO.finalResult, expertUserId: WO.expertUserId,
      expertName: systemUsers.displayName,
    })
    .from(WO)
    .leftJoin(systemUsers, eq(systemUsers.id, WO.expertUserId))
    .where(eq(WO.patientId, patientId))
    .orderBy(desc(WO.createdAt))
    .limit(1);
  if (!row) return null;
  const rework = await db
    .select({ reworkType: RW.reworkType, n: sql<number>`COUNT(*)::int` })
    .from(RW).where(eq(RW.workOrderId, row.id)).groupBy(RW.reworkType);
  const reworkCount = rework.reduce((n, r) => n + Number(r.n), 0);
  return {
    id: row.id,
    expertUserId: row.expertUserId,
    expertName: row.expertName ?? null,
    serviceType: row.serviceType,
    purpose: row.purpose ?? "initial_build",
    status: row.status,
    currentStage: row.currentStage,
    startedAt: row.startedAt ? new Date(row.startedAt).toISOString() : null,
    expectedDeliveryDate: row.expectedDeliveryDate ? String(row.expectedDeliveryDate) : null,
    completedAt: row.completedAt ? new Date(row.completedAt).toISOString() : null,
    finalResult: row.finalResult ?? null,
    reworkCount,
  };
}

// Every work order for a patient, newest first — the full manufacturing
// history (e.g. عناد built the limb in June, أيوب did a maintenance mold in
// July). Each order is an independent episode with its own expert, service
// type, dates and lifecycle. Read-only shape for the patient page.
/**
 * ══ **بطاقةُ كلّ أمرٍ تقول هويّتَها ومالَها** (٢٠٢٦-٠٩-٢٣) ═══════════════
 *
 * كان ملفُّ المريض يعرض بطاقتين متطابقتَي النصّ («أطراف صناعية — الخبير:
 * فلان») لا يفرّق بينهما إلّا المرحلةُ والتاريخ. فمَن يقرأ الملفَّ لا يعرف
 * أيُّ بطاقةٍ هي «أمر ٣٦٢» الذي يُكلَّم عنه، ولا أين المالُ منهما.
 *
 * فصارت تحمل **رقمَ الأمر وترتيبَ الجهاز على خيط المريض**، ومعهما المالُ
 * حين يملك السائلُ عرضَه.
 *
 * **والمالُ خلف بوّابته**: نقطةُ هذه الدالّة محروسةٌ بـ`canViewPatients`
 * لا بـ`canViewPayments`، فلو خرجت الأرقامُ بلا شرطٍ لفتحت باباً مالياً
 * جانبياً لمن حُجب عنه. و`includeMoney` يقرّرها **المنادي** من الجلسة.
 *
 * **والحقولُ تُحذَف ولا تُصفَّر** (درسُ إصلاح ٢٠٢٦-٠٩-٠٢): صفرٌ يُقرأ «لم
 * يدفع شيئاً» — كذبةٌ ماليةٌ لا حالةَ صلاحية.
 */
export async function getAllOrdersForPatient(
  patientId: number,
  opts: { includeMoney?: boolean } = {},
) {
  const includeMoney = opts.includeMoney === true;
  const rows = await db
    .select({
      id: WO.id, serviceType: WO.serviceType, purpose: WO.purpose, status: WO.status, currentStage: WO.currentStage,
      startedAt: WO.startedAt, expectedDeliveryDate: WO.expectedDeliveryDate,
      completedAt: WO.completedAt, finalResult: WO.finalResult, createdAt: WO.createdAt,
      expertUserId: WO.expertUserId, expertName: systemUsers.displayName,
      //  فرعُ الأمر — نافذةُ «إعادة قالب» (§4.jq) تطلب به خبراءَ فرعه.
      branchId: WO.branchId,
      //  **مَن أعطى الأمر** (طلبُ المالك ٢٠٢٦-٠٩-٣٠): يُقرأ مع التاريخ والوقت على البطاقة، فيُعرَف في
      //  الأوامر المكرّرة مَن كرّرها ومتى. `assigned_by` مكتوبٌ على كلّ أمرٍ منذ إنشائه.
      createdByName: sql<string | null>`(SELECT su.display_name FROM system_users su WHERE su.id = ${WO.assignedBy})`,
      //  **ماذا يُصنَع أو يُصان** (ترحيل ٠٦٠) — يقرؤه الخبيرُ في أمره
      //  والفريقُ في ملفّ المريض، بلا أن يسأل أحد.
      maintenanceComponent: WO.maintenanceComponent,
      isFollowup: WO.maintenanceIsFollowup,
      //  **القالبُ الاختباري** (§4.bz) — شريطُ صفحة المريض وخيارُ «سبب الحضور» يقرآنه من هنا.
      holdReasonCode: WO.holdReasonCode,
      trialSocketCount: WO.trialSocketCount, trialFinalDate: WO.trialFinalDate,
      deviceEpisodeId: WO.deviceEpisodeId,
      requestedItem: PDE.requestedItem,
      //  **وأجزاءُ الطلب الإضافيّة** (§4.ct) — الخبيرُ يصنع القالبَ والسليكونَ والقدمَ معاً.
      extraComponents: PDE.extraComponents,
      deviceSequence: PDE.sequenceNumber,
      agreedCost: PDE.agreedCost,
      maintenanceFinalPrice: WO.maintenanceFinalPrice,
      maintenanceOriginalPrice: WO.maintenanceOriginalPrice,
      maintenanceUnderWarranty: WO.maintenanceUnderWarranty,
      //  **الأمرُ المُبطَل إدارياً يُقال مُبطَلاً** (ترحيل ٠٦٤): يبقى في
      //  السجلّ بمراحله وختمه، لكن الشاشةَ لا تعرضه كعمليةٍ قائمة ولا تفتح
      //  عليه بابَ تصحيحٍ ثانٍ.
      adminVoidReversalId: WO.adminVoidReversalId,
    })
    .from(WO)
    .leftJoin(systemUsers, eq(systemUsers.id, WO.expertUserId))
    .leftJoin(PDE, eq(PDE.id, WO.deviceEpisodeId))
    .where(eq(WO.patientId, patientId))
    .orderBy(desc(WO.createdAt));
  // Delivery-date changes travel WITH the orders so the patient page can show
  // them to the whole team — the change and its mandatory reason are part of
  // the patient's record, not a private note on the expert's board.
  const orderIds = rows.map((r) => r.id);
  const changes = orderIds.length
    ? await db
        .select({
          workOrderId: WH.workOrderId,
          notes: WH.notes,
          createdAt: WH.createdAt,
          byName: systemUsers.displayName,
        })
        .from(WH)
        .leftJoin(systemUsers, eq(systemUsers.id, WH.performedBy))
        .where(and(inArray(WH.workOrderId, orderIds), eq(WH.actionType, "date_change")))
        .orderBy(asc(WH.createdAt))
    : [];
  //  ══ **المدفوعُ على كلّ جهاز** — تجميعٌ واحد لا استعلامٌ لكلّ بطاقة ══
  //  ولا يُسأل أصلاً حين لا يملك السائلُ عرضَ المال.
  const episodeIds = Array.from(new Set(
    rows.map((r) => r.deviceEpisodeId).filter((v): v is number => v !== null && v !== undefined),
  ));
  const paidByEpisode = new Map<number, number>();
  if (includeMoney && episodeIds.length > 0) {
    const idArray = `{${episodeIds.map((n) => Number(n)).filter((n) => Number.isFinite(n)).join(",")}}`;
    const paid = await db.execute<{ device_episode_id: number; paid: number }>(sql`
      SELECT device_episode_id, COALESCE(SUM(amount), 0)::int AS paid
        FROM payments
       WHERE device_episode_id = ANY(${idArray}::int[])
       GROUP BY device_episode_id
    `);
    for (const row of paid.rows ?? []) {
      paidByEpisode.set(Number(row.device_episode_id), Number(row.paid));
    }
  }

  const changesByOrder = new Map<number, { note: string; byName: string | null; at: string | null }[]>();
  for (const c of changes) {
    const list = changesByOrder.get(c.workOrderId) ?? [];
    list.push({
      note: c.notes ?? "",
      byName: c.byName ?? null,
      at: c.createdAt ? new Date(c.createdAt).toISOString() : null,
    });
    changesByOrder.set(c.workOrderId, list);
  }

  return rows.map((r) => ({
    id: r.id,
    expertUserId: r.expertUserId,
    expertName: r.expertName ?? null,
    serviceType: r.serviceType,
    purpose: r.purpose ?? "initial_build",
    status: r.status,
    currentStage: r.currentStage,
    startedAt: r.startedAt ? new Date(r.startedAt).toISOString() : null,
    expectedDeliveryDate: r.expectedDeliveryDate ? String(r.expectedDeliveryDate) : null,
    completedAt: r.completedAt ? new Date(r.completedAt).toISOString() : null,
    createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : null,
    createdByName: r.createdByName ?? null,
    finalResult: r.finalResult ?? null,
    active: r.status !== "completed" && r.status !== "cancelled",
    adminVoidReversalId: r.adminVoidReversalId ?? null,
    dateChanges: changesByOrder.get(r.id) ?? [],
    //  هويّةُ الجهاز — تُعرَض للجميع: رقمٌ وترتيبٌ لا مال.
    deviceEpisodeId: r.deviceEpisodeId ?? null,
    deviceSequence: r.deviceSequence ?? null,
    requestedItem: r.requestedItem ?? null,
    extraComponents: normalizeExtraComponents(r.requestedItem, r.extraComponents),
    isFollowup: r.isFollowup === true,
    //  **القالبُ الاختباري** (§4.bz): بانتظار النهائي أم لا، وموعدُه، وكم مرّة — للشريط وخيار «سبب الحضور».
    trialAwaiting: isTrialAwaiting({ status: r.status, holdReasonCode: r.holdReasonCode }),
    trialFinalDate: r.trialFinalDate ? String(r.trialFinalDate) : null,
    trialSocketCount: Number(r.trialSocketCount ?? 0),
    //  **وجزءُ الصيانة** — كان يُقرأ ولا يُرسَل؛ بطاقةُ التعديل تقول به «صيانة الركبة» (§4.ar البند ٢١).
    maintenanceComponent: r.maintenanceComponent ?? null,
    //  والمالُ بشرطه، محذوفاً لا مصفَّراً.
    ...(includeMoney
      ? {
        agreedCost: r.deviceEpisodeId === null ? null : Number(r.agreedCost ?? 0),
        paidOnDevice: r.deviceEpisodeId === null
          ? null : (paidByEpisode.get(r.deviceEpisodeId) ?? 0),
        maintenanceFinalPrice: r.maintenanceFinalPrice === null
          || r.maintenanceFinalPrice === undefined ? null : Number(r.maintenanceFinalPrice),
        maintenanceOriginalPrice: r.maintenanceOriginalPrice === null
          || r.maintenanceOriginalPrice === undefined ? null : Number(r.maintenanceOriginalPrice),
        maintenanceUnderWarranty: r.maintenanceUnderWarranty ?? null,
      }
      : {}),
  }));
}

// ---- admin / manager overview aggregations (done in SQL) ---------------------

export async function getOverview(scope: { branchIds?: number[] | null }) {
  //  نفسُ شرط القائمة بحرفه — فلا تقول اللوحةُ عدداً وتقول القائمةُ غيرَه.
  const branchCond = scope.branchIds && scope.branchIds.length > 0
    ? branchOrPatientAccessSql(scope.branchIds, "prosthetic_work_orders.branch_id",
      "prosthetic_work_orders.patient_id")
    : sql`TRUE`;
  //  ══ **والمحذوفُ خارجَ اللوحة كما هو خارجَ القائمة** (٢٠٢٦-٠٩-٢٥) ══════
  //  `listOrders` تُخرج أوامرَ مرضى السلّة (`orderConditions` ⟵
  //  `activePatientDrizzle`)، وكانت اللوحةُ تعدّها — فيزيد المربّعُ على
  //  الشريط بعددهم، ويضغط المالكُ الشريطَ فلا يجد الفرق. والشرطُ هنا على
  //  الأوامر نفسِها، فيتبعه كلُّ ما يُشتقّ منها: المربّعات · الخبراء ·
  //  الفروع · المراحل · أسبابُ إعادة العمل. والاستعادةُ تُعيده كما كان.
  const activeCond = belongsToActivePatientSql("prosthetic_work_orders");

  const orders = await db.select({
    id: WO.id, branchId: WO.branchId, expertUserId: WO.expertUserId, serviceType: WO.serviceType,
    status: WO.status, currentStage: WO.currentStage, expectedDeliveryDate: WO.expectedDeliveryDate,
    startedAt: WO.startedAt, completedAt: WO.completedAt, finalResult: WO.finalResult,
    createdAt: WO.createdAt, updatedAt: WO.updatedAt,
    //  العذرُ المكتوب — يفرّق «متأخرٌ بدون عذر» عن «متأخرٌ بعذر».
    holdReasonCode: WO.holdReasonCode,
    expertName: systemUsers.displayName, branchName: branches.name,
  })
    .from(WO)
    .leftJoin(systemUsers, eq(systemUsers.id, WO.expertUserId))
    .leftJoin(branches, eq(branches.id, WO.branchId))
    .where(and(branchCond, activeCond));

  const ids = orders.map((o) => o.id);
  const reworkRows = ids.length
    ? await db.select({ workOrderId: RW.workOrderId, reworkType: RW.reworkType, reasonCode: RW.reasonCode })
        .from(RW).where(inArray(RW.workOrderId, ids))
    : [];

  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Baghdad" });
  const notFinished = (s: string) => s !== "completed" && s !== "cancelled";

  // Per-expert aggregation.
  const experts = new Map<number, any>();
  const stageCounts: Record<string, number> = {};
  const reasonCounts: Record<string, number> = {};
  const branchAgg = new Map<number, any>();
  //  ══ «متأخرة» صارت اثنتين (قرارُ المالك ٢٠٢٦-٠٩-٢٤) ═══════════════════
  //  `overdue` = **متأخرةٌ بدون عذرٍ مكتوب** وحدَها — «الأحمرُ فقط وفقط لمن
  //  متأخرٌ وليس لديه عذر» — و`overdueExcused` = متأخرةٌ بعذر. ومجموعُهما ما
  //  كان `overdue` يعدّه قبلها بالضبط. والتعريفُ `latenessOf` نفسُه الذي
  //  تُرشِّح به شرائطُ الشاشة، فلا يقول المربّعُ رقماً ويقول الشريطُ غيرَه.
  let overdue = 0, overdueExcused = 0, ready = 0, completed = 0, stale = 0;

  const reworkByOrder = new Map<number, number>();
  for (const r of reworkRows) {
    reworkByOrder.set(r.workOrderId, (reworkByOrder.get(r.workOrderId) ?? 0) + 1);
    if (r.reasonCode) reasonCounts[r.reasonCode] = (reasonCounts[r.reasonCode] ?? 0) + 1;
  }

  for (const o of orders) {
    stageCounts[o.currentStage] = (stageCounts[o.currentStage] ?? 0) + 1;
    //  «مضى موعدُه ولم ينتهِ» — الشرطُ نفسُه الذي يحسب به `listOrders`
    //  حقلَ `isOverdue` — ثمّ يُصنَّف بالعذر المكتوب مرّةً واحدة للصفّ.
    const late = latenessOf({
      isOverdue: isOrderOverdue(o.expectedDeliveryDate, o.status, today),
      holdReasonCode: o.holdReasonCode,
    });
    if (late === "late") overdue++;
    else if (late === "late_excused") overdueExcused++;
    if (o.currentStage === "ready_for_fitting") ready++;
    if (o.status === "completed") completed++;
    if (notFinished(o.status) && daysSince(o.updatedAt) >= 14) stale++;

    const e = experts.get(o.expertUserId) ?? {
      expertUserId: o.expertUserId, expertName: o.expertName ?? `#${o.expertUserId}`,
      total: 0, active: 0, completed: 0, overdue: 0, overdueExcused: 0, reworks: 0,
      firstFitSuccess: 0, completedWithResult: 0, durationSum: 0, durationCount: 0,
      //  **غيرُ المكتملة مقسومةً** (§4.gc): بعذر · بلا عذر · بلا موعد · فات موعدها · راكدة — بقاعدة `expert_open_orders` وحدها،
      //  وهي قاعدةُ ورقة الطباعة نفسُها. و`open.open` يساوي `active` دائماً.
      open: emptyOpenSummary(),
    };
    addToOpenSummary(e.open, {
      status: o.status, expectedDeliveryDate: o.expectedDeliveryDate, holdReasonCode: o.holdReasonCode, assignedAt: o.createdAt,
    }, today);
    e.total++;
    if (notFinished(o.status)) e.active++;
    if (o.status === "completed") {
      e.completed++;
      if (o.finalResult) {
        e.completedWithResult++;
        if (o.finalResult === "first_fit_success") e.firstFitSuccess++;
      }
      if (o.startedAt && o.completedAt) {
        e.durationSum += Math.max(0, (new Date(o.completedAt).getTime() - new Date(o.startedAt).getTime()) / 86_400_000);
        e.durationCount++;
      }
    }
    if (late === "late") e.overdue++;
    else if (late === "late_excused") e.overdueExcused++;
    e.reworks += reworkByOrder.get(o.id) ?? 0;
    experts.set(o.expertUserId, e);

    const b = branchAgg.get(o.branchId) ?? { branchId: o.branchId, branchName: o.branchName ?? `#${o.branchId}`, total: 0, completed: 0, overdue: 0, overdueExcused: 0 };
    b.total++;
    if (o.status === "completed") b.completed++;
    if (late === "late") b.overdue++;
    else if (late === "late_excused") b.overdueExcused++;
    branchAgg.set(o.branchId, b);
  }

  const expertList = Array.from(experts.values()).map((e) => ({
    ...e,
    avgDurationDays: e.durationCount ? Math.round(e.durationSum / e.durationCount) : null,
    firstFitRate: e.completedWithResult ? Math.round((e.firstFitSuccess / e.completedWithResult) * 100) : null,
  })).sort((a, b) => b.total - a.total);

  const topReasons = Object.entries(reasonCounts)
    .map(([code, n]) => ({ code, count: n }))
    .sort((a, b) => b.count - a.count);

  return {
    totals: { total: orders.length, overdue, overdueExcused, ready, completed, stale },
    stageCounts,
    experts: expertList,
    topReasons,
    branches: sortByBranchDisplay(Array.from(branchAgg.values()), (b) => b.branchName, (b) => b.branchId), //  بترتيب العرض الواحد (§4.gt)
  };
}

// Guard used by routes: is `stage` valid for the order's service type?
export function stageValidFor(serviceType: string, stage: string, purpose?: string | null): boolean {
  return stagesForOrder(serviceType, purpose).includes(stage);
}

// ══ تعديلُ تاريخ إسناد الأمر — للمسؤول وحده (§4.ck) ═════════════════════════════
export class AssignmentDateError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const STAGE_EVENT_LABEL: Record<string, string> = {
  stage_change: "انتقال مرحلة", status_change: "تغيير حالة", reassigned: "تحويل خبير", rework: "إعادة عمل",
  delivered: "تسليم", date_change: "تحديد موعد التسليم", hold_reason: "كتابة سبب التوقّف", mold_return: "حضور لأخذ القالب", trial_socket: "تسليم قالب اختباري", trial_return: "عودة للقالب النهائي",
  cancel_request: "طلب إلغاء", cancel_request_rejected: "رفض طلب الإلغاء", cancel_request_withdrawn: "سحب طلب الإلغاء", cancel_request_lapsed: "سقوط طلب الإلغاء", reopened: "إعادة فتح الأمر",
  socket_remake_request: "طلب إعادة قالب", socket_remake: "إعادة قالب باعتماد المسؤول", socket_remake_rejected: "رفض طلب إعادة القالب",
  ...LATE_CAP_HISTORY_LABELS,
};

/**
 * ينقل `created_at` للأمر وسطرِ «إنشاء الأمر» في سجلّه إلى اليوم الجديد **بساعة الإنشاء نفسِها بتوقيت بغداد**، ويكتب سطرَ سجلٍّ
 * بالتاريخين والسبب. تحت قفل الصفّ، وبالقواعد نفسِها (`assignmentDateError`) مقروءةً من القاعدة لا من الطلب.
 */
export async function changeAssignmentDate(p: { orderId: number; newDay: string; reason: string; performedBy: number | null }) {
  return db.transaction(async (tx) => {
    const [o] = await tx.select().from(WO).where(eq(WO.id, p.orderId)).for("update");
    if (!o) throw new AssignmentDateError(404, "الأمر غير موجود");
    const [pt] = await tx.select({ createdAt: patients.createdAt }).from(patients).where(eq(patients.id, o.patientId));
    const hist = await tx.select({ actionType: WH.actionType, createdAt: WH.createdAt }).from(WH)
      .where(eq(WH.workOrderId, o.id)).orderBy(asc(WH.createdAt));
    //  أوّلُ حدثٍ حقيقيّ بعد الإنشاء — لا سطرُ الإنشاء نفسُه، ولا تعديلُ تاريخٍ سابق.
    const later = hist.filter((h) => h.actionType !== "created" && h.actionType !== ASSIGNMENT_DATE_ACTION);
    //  **وما سبق إعادةَ الفتح لا يقيّده** (§4.gd التكملة ٢): أمرٌ أُعيد فتحُه يحمل أحداثاً قبله (إلغاؤه وما قبله) — تلك
    //  تاريخٌ وقع لا مراحلُ هذه البداية. والحدُّ **آخرُ سطر «إعادة فتح»** لا تاريخُ الإسناد: الإسنادُ يتحرّك (قد يُختار يومٌ
    //  قبل الإلغاء القديم)، والفتحُ لحظةٌ ثابتة (مراجعة Codex على #718). وفي الأمر بلا فتحٍ فكلُّ حدثٍ لاحقٌ يقيّده كما كان.
    const reopens = hist.filter((h) => h.actionType === "reopened");
    const boundary = reopens.length ? new Date(reopens[reopens.length - 1].createdAt).getTime() : -Infinity;
    const candidates: { day: string; label: string; at: number }[] = later
      .filter((h) => h.actionType !== "reopened" && new Date(h.createdAt).getTime() > boundary)
      .map((h) => ({
        day: baghdadDay(h.createdAt), label: STAGE_EVENT_LABEL[h.actionType] ?? h.actionType, at: new Date(h.createdAt).getTime(),
      }));
    if (o.startedAt && new Date(o.startedAt).getTime() > boundary) {
      candidates.push({ day: baghdadDay(o.startedAt), label: "بدء العمل", at: new Date(o.startedAt).getTime() });
    }
    candidates.sort((a, b) => a.at - b.at);
    const currentDay = baghdadDay(o.createdAt);
    const err = assignmentDateError({
      newDay: p.newDay, currentDay, today: baghdadTodayYmd(),
      patientRegisteredDay: pt?.createdAt ? baghdadDay(pt.createdAt) : null,
      status: o.status, firstLaterEvent: candidates[0] ? { day: candidates[0].day, label: candidates[0].label } : null,
    });
    if (err) throw new AssignmentDateError(err.startsWith("هذا هو") ? 409 : 400, err);

    //  ساعةُ الإنشاء نفسُها بتوقيت بغداد (UTC+3 بلا توقيتٍ صيفيّ) — فاليومُ يتغيّر والترتيبُ داخل اليوم يبقى.
    const timeOfDay = new Date(o.createdAt).toLocaleTimeString("en-GB", { timeZone: "Asia/Baghdad", hour12: false });
    let newAt = new Date(`${p.newDay}T${timeOfDay}+03:00`);
    //  ولا تتجاوز اللحظةُ الجديدة الآنَ ولا أوّلَ حدثٍ لاحق (يومٌ واحد بساعتين مختلفتين).
    const ceiling = Math.min(Date.now(), candidates[0]?.at ?? Infinity);
    if (newAt.getTime() > ceiling) newAt = new Date(ceiling - 1000);

    await tx.update(WO).set({ createdAt: newAt, updatedAt: new Date() }).where(eq(WO.id, o.id));
    //  وسطرُ «إنشاء الأمر» يتبع الإسنادَ في الأمر العاديّ (يومٌ واحد لهما) — **أمّا المُعاد فتحُه فإنشاؤه يبقى بيومه الحقيقيّ**
    //  كما وعدت `reopenCancelledOrder`، فتعديلٌ لاحق لا يمحوه (مراجعة Codex على #718).
    if (!reopens.length) {
      await tx.update(WH).set({ createdAt: newAt })
        .where(and(eq(WH.workOrderId, o.id), eq(WH.actionType, "created")));
    }
    await tx.insert(WH).values({
      workOrderId: o.id, actionType: ASSIGNMENT_DATE_ACTION, fromStage: null, toStage: null,
      notes: assignmentDateNote(currentDay, p.newDay, p.reason), performedBy: p.performedBy,
    });
    return { orderId: o.id, branchId: o.branchId, fromDay: currentDay, toDay: p.newDay, from: o.createdAt, to: newAt };
  });
}


// ══ «عاد لأخذ القالب» (§4.cl) ══════════════════════════════════════════════
export class MoldReturnNotEligibleError extends Error {
  constructor() { super("work order is not awaiting the mold"); this.name = "MoldReturnNotEligibleError"; }
}

/**
 * **حضر المريضُ لأخذ القالب** — من الاستعلامات، على أمره القائم: زيارةُ حضورٍ بتاريخها، وسطرٌ في الخطّ الزمنيّ، وتنبيهُ الخبير.
 * المرحلةُ لا تتحرّك (يحرّكها الخبيرُ ويلتزم بموعد التسليم عندها)، ولا مال. وأمرٌ «بانتظار المريض» يعود نشطاً — زال سببُ توقّفه.
 */
export async function recordMoldReturn(params: {
  orderId: number; day: string; note: string | null; actingBranchId: number | null; performedBy: number | null;
}): Promise<ProstheticWorkOrder> {
  return await db.transaction(async (tx) => {
    const [o] = await tx.select().from(WO).where(eq(WO.id, params.orderId)).for("update");
    if (!o || !isMoldReturnEligible(o)) throw new MoldReturnNotEligibleError();
    const resume = o.status === "waiting_patient";
    const [updated] = resume
      ? await tx.update(WO).set({ status: "active", updatedAt: new Date() }).where(eq(WO.id, o.id)).returning()
      : [o];
    await tx.insert(WH).values({
      workOrderId: o.id, actionType: MOLD_RETURN_ACTION,
      fromStage: o.currentStage, toStage: o.currentStage,
      notes: moldReturnNote(params.day, params.note) + (resume ? " — وعاد الأمر نشطاً" : ""),
      performedBy: params.performedBy,
    });
    const today = baghdadTodayYmd();
    await recordAttendanceVisitTx(tx, {
      patientId: o.patientId, serviceType: o.serviceType, branchId: params.actingBranchId ?? o.branchId,
      deviceEpisodeId: o.deviceEpisodeId, reason: ATTENDANCE_REASONS.moldReturn, notes: params.note,
      createdBy: params.performedBy, at: params.day === today ? null : baghdadMomentOn(params.day).at,
    });
    await notifyMoldReturn(tx, {
      orderId: o.id, patientId: o.patientId, branchId: params.actingBranchId ?? o.branchId,
      expertUserId: o.expertUserId, actorUserId: params.performedBy,
    });
    return updated;
  });
}


// ══ «إعادة قالب» (§4.jq، ترحيل ٢٤٤) ══════════════════════════════════════════════════════════════════════════════
//  الاستعلاماتُ يطلب بسببٍ واحد وخبيرٍ يختاره ⟵ المسؤولُ وحده يعتمد ⟵ يُلغى القالبُ الحاليّ **داخل الأمر نفسِه**: صفُّ إعادة عملٍ بسبب
//  «إعادة تصنيع»، والمرحلةُ ترجع إلى القالب إن تجاوزها، والأمرُ نشطٌ عند الخبير المختار، وتنبيهُه بنصّ المالك. **بلا مالٍ إطلاقاً** (قولُ
//  المالك: «اعادة تصنيع بدون مال … بسبب مشكلة بالتصنيع الاولي») — والأمرُ لا يُلغى كاملاً كي لا يسقط سعرُ الجهاز من حساب المريض.

export class SocketRemakeError extends Error {
  constructor(message: string, public readonly status = 409) { super(message); this.name = "SocketRemakeError"; }
}

export type SocketRemakeRow = typeof SRR.$inferSelect;

/** طلبٌ جديد — وزيارةُ حضورٍ «طلب إعادة قالب» (المريضُ حضر فعلاً)، وتنبيهُ المسؤول. لا يصل الخبيرَ شيء. */
export async function createSocketRemakeRequest(p: {
  orderId: number; reason: string; expertUserId: number; actingBranchId: number | null;
  userId: number | null; userName: string | null;
}, after: (tx: any, row: SocketRemakeRow, order: ProstheticWorkOrder) => Promise<void>): Promise<SocketRemakeRow> {
  return await db.transaction(async (tx) => {
    const [o] = await tx.select().from(WO).where(eq(WO.id, p.orderId)).for("update");
    if (!o || !isSocketRemakeEligible(o as SocketRemakeOrderLike)) throw new SocketRemakeError("NOT_ELIGIBLE");
    const [dup] = await tx.select({ id: SRR.id }).from(SRR).where(and(eq(SRR.workOrderId, o.id), eq(SRR.status, "pending"))).limit(1);
    if (dup) throw new SocketRemakeError("على هذا الأمر طلبُ إعادة قالب ينتظر اعتماد المسؤول — لا حاجةَ لإرساله ثانيةً");
    const v = await validateExpertForBranchTx(tx, p.expertUserId, o.branchId);
    if (!v.ok) throw new SocketRemakeError(v.reason, 400);
    const [row] = await tx.insert(SRR).values({
      workOrderId: o.id, branchId: o.branchId, reason: p.reason, expertUserId: p.expertUserId,
      currentExpertUserId: o.expertUserId, requestedBy: p.userId, requestedByName: p.userName,
    }).returning();
    await tx.insert(WH).values({
      workOrderId: o.id, actionType: "socket_remake_request",
      fromStage: o.currentStage, toStage: o.currentStage,
      notes: `طلب إعادة قالب — ${p.reason} (بانتظار اعتماد المسؤول)`,
      performedBy: p.userId,
    });
    await recordAttendanceVisitTx(tx, {
      patientId: o.patientId, serviceType: o.serviceType, branchId: p.actingBranchId ?? o.branchId,
      deviceEpisodeId: o.deviceEpisodeId, reason: ATTENDANCE_REASONS.socketRemake, notes: p.reason,
      createdBy: p.userId, at: null,
    });
    await notifySocketRemakePending(tx, {
      requestId: row.id, orderId: o.id, patientId: o.patientId, branchId: o.branchId, reason: p.reason,
      expertName: await expertNameOf(tx, p.expertUserId), changedExpert: p.expertUserId !== o.expertUserId,
      actorName: p.userName, actorUserId: p.userId,
    });
    await after(tx, row, o);
    return row;
  });
}

/** الطلباتُ للعرض — مع المريض والأمر والخبيرين (المريضُ من الأمر دائماً). */
export async function listSocketRemakeRequests(p: { status: string | null; requestedBy: number | null; workOrderId?: number | null; id?: number | null; limit: number }) {
  const r = await db.execute(sql`
    SELECT r.*, wo.patient_id, wo.current_stage, wo.status AS order_status,
           p.name AS patient_name, p.patient_code, b.name AS branch_name,
           e.display_name AS expert_name, ce.display_name AS current_expert_name,
           pde.requested_item, pde.extra_components, pde.sequence_number
      FROM socket_remake_requests r
      JOIN prosthetic_work_orders wo ON wo.id = r.work_order_id
      JOIN patients p ON p.id = wo.patient_id
      LEFT JOIN branches b ON b.id = wo.branch_id
      LEFT JOIN system_users e ON e.id = r.expert_user_id
      LEFT JOIN system_users ce ON ce.id = COALESCE(r.current_expert_user_id, wo.expert_user_id)
      LEFT JOIN patient_device_episodes pde ON pde.id = wo.device_episode_id
     WHERE (${p.status}::text IS NULL OR r.status = ${p.status}::text)
       AND (${p.requestedBy}::int IS NULL OR r.requested_by = ${p.requestedBy}::int)
       AND (${p.workOrderId ?? null}::int IS NULL OR r.work_order_id = ${p.workOrderId ?? null}::int)
       AND (${p.id ?? null}::int IS NULL OR r.id = ${p.id ?? null}::int)
     ORDER BY r.requested_at DESC, r.id DESC
     LIMIT ${p.limit}`);
  return r.rows as any[];
}

export async function pendingSocketRemakeCount(): Promise<number> {
  const r = await db.execute(sql`SELECT COUNT(*)::int AS n FROM socket_remake_requests r
    JOIN prosthetic_work_orders wo ON wo.id = r.work_order_id WHERE r.status = 'pending'`);
  return Number((r.rows[0] as any)?.n ?? 0);
}

/**
 * **طلباتُ إلغاء أوامر التصنيع المعلَّقة** (§4.gd التكملة — طلبُ المالك ٢٠٢٦-١٢-١١: «لا يصل للطلبات التي بانتظار الاعتماد») — تُعرض في
 * «طلبات التصحيح» وتُعدّ في شارتها. القرارُ نفسُه في صفحة الأمر كما كان (موافقة وإلغاء الأمر · رفض الطلب).
 */
export async function listPendingCancelRequests(limit = 200) {
  const r = await db.execute(sql`
    SELECT wo.id AS work_order_id, wo.patient_id, wo.current_stage, wo.cancel_requested_at, wo.cancel_request_note,
           p.name AS patient_name, p.patient_code, b.name AS branch_name,
           e.display_name AS expert_name, u.display_name AS requested_by_name,
           pde.requested_item, pde.extra_components, pde.sequence_number
      FROM prosthetic_work_orders wo
      JOIN patients p ON p.id = wo.patient_id
      LEFT JOIN branches b ON b.id = wo.branch_id
      LEFT JOIN system_users e ON e.id = wo.expert_user_id
      LEFT JOIN system_users u ON u.id = wo.cancel_requested_by
      LEFT JOIN patient_device_episodes pde ON pde.id = wo.device_episode_id
     WHERE wo.cancel_requested_at IS NOT NULL
     ORDER BY wo.cancel_requested_at DESC, wo.id DESC
     LIMIT ${limit}`);
  return r.rows as any[];
}

export async function pendingCancelRequestCount(): Promise<number> {
  const r = await db.execute(sql`SELECT COUNT(*)::int AS n FROM prosthetic_work_orders WHERE cancel_requested_at IS NOT NULL`);
  return Number((r.rows[0] as any)?.n ?? 0);
}

/** طلبُ المريض المعلَّق لكلّ أمر — لبطاقة النافذة («بانتظار اعتماد المسؤول»). */
export async function pendingSocketRemakesForPatient(patientId: number) {
  const r = await db.execute(sql`SELECT r.id, r.work_order_id, r.reason, r.requested_at, r.requested_by_name
      FROM socket_remake_requests r JOIN prosthetic_work_orders wo ON wo.id = r.work_order_id
     WHERE r.status = 'pending' AND wo.patient_id = ${patientId}`);
  return r.rows as any[];
}

/**
 * **الاعتماد** — معاملةٌ واحدة: حجزُ الطلب المعلَّق ⟵ قفلُ الأمر (ولم يُسلَّم ولم يُلغَ بعد) ⟵ صفُّ إعادة العمل ⟵ الخبيرُ المختار ⟵ المرحلةُ
 * والحالة ⟵ سطرُ السجلّ ⟵ التنبيهات. وأيُّ فشلٍ يُرجع كلَّ شيء والطلبُ يبقى معلَّقاً.
 */
export async function approveSocketRemake(id: number, p: { userId: number | null; userName: string | null; note: string | null },
  after: (tx: any, row: SocketRemakeRow, order: ProstheticWorkOrder, before: { stage: string; expertUserId: number }) => Promise<void>) {
  return await db.transaction(async (tx) => {
    const [claimed] = await tx.update(SRR)
      .set({ status: "approved", decidedBy: p.userId, decidedByName: p.userName, decidedAt: new Date(), decisionNote: p.note })
      .where(and(eq(SRR.id, id), eq(SRR.status, "pending"))).returning();
    if (!claimed) throw new SocketRemakeError("الطلب ليس معلَّقاً");
    const live = await lockOrder(tx, claimed.workOrderId);
    if (live.status === "completed" || live.status === "cancelled") {
      throw new SocketRemakeError("الأمرُ سُلِّم أو أُلغي بعد الطلب — ارفض الطلب، وللجهاز المُسلَّم «صيانة»");
    }
    const [o] = await tx.select().from(WO).where(eq(WO.id, claimed.workOrderId));
    if (o.adminVoidReversalId != null) throw new SocketRemakeError("الأمرُ أُبطل إدارياً — ارفض الطلب");
    const v = await validateExpertForBranchTx(tx, claimed.expertUserId, o.branchId);
    if (!v.ok) throw new SocketRemakeError(`${v.reason} — ارفض الطلب واطلب خبيراً آخر`, 400);
    const toStage = socketRemakeStage(o.serviceType, o.purpose, live.currentStage);
    const changedExpert = claimed.expertUserId !== live.expertUserId;
    await tx.insert(RW).values({
      workOrderId: o.id, reworkType: REWORK_TYPE, reasonCode: "remake",
      reasonDetails: `إعادة قالب — ${claimed.reason}`, stageWhenDetected: live.currentStage, createdBy: p.userId,
    });
    const [updated] = await tx.update(WO).set({
      currentStage: toStage, status: "active", holdReasonCode: null, holdNote: null,
      expertUserId: claimed.expertUserId, updatedAt: new Date(),
    }).where(eq(WO.id, o.id)).returning();
    if (changedExpert) {
      await tx.insert(WH).values({
        workOrderId: o.id, actionType: "reassigned", fromStage: live.currentStage, toStage: live.currentStage,
        notes: `تحويل من الخبير ${await expertNameOf(tx, live.expertUserId)} إلى ${await expertNameOf(tx, claimed.expertUserId)} — السبب: إعادة قالب`,
        performedBy: p.userId,
        fromExpertUserId: live.expertUserId, toExpertUserId: claimed.expertUserId,
      });
    }
    const [h] = await tx.insert(WH).values({
      workOrderId: o.id, actionType: SOCKET_REMAKE_ACTION, fromStage: live.currentStage, toStage,
      notes: `إعادة قالب باعتماد ${p.userName ?? "المسؤول"} — أُلغي القالب الحالي — السبب: ${claimed.reason}`
        + (claimed.requestedByName ? ` — طلبه ${claimed.requestedByName}` : "") + (p.note ? ` — ${p.note}` : ""),
      performedBy: p.userId,
    }).returning({ id: WH.id });
    if (toStage !== live.currentStage) await recordStageEvent(tx, { order: updated, stage: toStage, historyId: h.id });
    await notifySocketRemakeApproved(tx, {
      orderId: o.id, patientId: o.patientId, branchId: o.branchId, reason: claimed.reason, approverName: p.userName,
      expertUserId: claimed.expertUserId, oldExpertUserId: live.expertUserId, requesterUserId: claimed.requestedBy, actorUserId: p.userId,
    });
    await after(tx, claimed, updated, { stage: live.currentStage, expertUserId: live.expertUserId });
    return { request: claimed, order: updated };
  });
}

export async function rejectSocketRemake(id: number, p: { userId: number | null; userName: string | null; note: string | null },
  after: (tx: any, row: SocketRemakeRow, order: ProstheticWorkOrder) => Promise<void>) {
  return await db.transaction(async (tx) => {
    const [claimed] = await tx.update(SRR)
      .set({ status: "rejected", decidedBy: p.userId, decidedByName: p.userName, decidedAt: new Date(), decisionNote: p.note })
      .where(and(eq(SRR.id, id), eq(SRR.status, "pending"))).returning();
    if (!claimed) throw new SocketRemakeError("الطلب ليس معلَّقاً");
    const [o] = await tx.select().from(WO).where(eq(WO.id, claimed.workOrderId));
    await tx.insert(WH).values({
      workOrderId: o.id, actionType: "socket_remake_rejected", fromStage: o.currentStage, toStage: o.currentStage,
      notes: `رُفض طلب إعادة القالب — الأمر مستمرّ كما هو${p.note ? ` — ${p.note}` : ""}`,
      performedBy: p.userId,
    });
    await notifySocketRemakeRejected(tx, {
      orderId: o.id, patientId: o.patientId, branchId: o.branchId, note: p.note, requesterUserId: claimed.requestedBy, actorUserId: p.userId,
    });
    await after(tx, claimed, o);
    return { request: claimed, order: o };
  });
}

// ---- §4.ju — ما حُوِّل من الخبير إلى غيره ------------------------------------------------------

export interface TransferredOutRow {
  historyId: number;
  orderId: number;
  patientName: string;
  patientCode: string | null;
  branchName: string | null;
  serviceType: string;
  /** يومُ التحويل — منه لم يعد الأمرُ عند هذا الخبير. */
  at: string;
  toName: string | null;
  /** خبيرُ الأمر اليوم — قد يكون غيرَ المستلم لو حُوِّل ثانيةً، أو الخبيرَ نفسَه لو عاد إليه. */
  currentExpertName: string | null;
  backWithMe: boolean;
  status: string;
}

/**
 * **ما سُحب من الخبير** (طلبُ المالك ٢٠٢٦-١٢-١٧): كلُّ سطر `reassigned` مُرسِلُه هذا الخبير، الأحدثُ أوّلاً — لمريضٍ خارج السلّة.
 * للقراءة وحدها: الخبيرُ القديم لا يفتح الأمرَ (العزلُ كما هو)، ويرى متى سلّمه ولمن.
 */
export async function listTransfersFromExpert(expertUserId: number, limit = 300): Promise<TransferredOutRow[]> {
  const r = await db.execute(sql`
    SELECT h.id AS history_id, o.id AS order_id, p.name AS patient_name, p.patient_code, b.name AS branch_name,
           o.service_type, h.created_at AS at, tu.display_name AS to_name, cu.display_name AS current_name,
           o.expert_user_id, o.status
      FROM prosthetic_work_history h
      JOIN prosthetic_work_orders o ON o.id = h.work_order_id
      JOIN patients p ON p.id = o.patient_id AND p.deleted_at IS NULL
      LEFT JOIN branches b ON b.id = o.branch_id
      LEFT JOIN system_users tu ON tu.id = h.to_expert_user_id
      LEFT JOIN system_users cu ON cu.id = o.expert_user_id
     WHERE h.action_type = 'reassigned' AND h.from_expert_user_id = ${expertUserId}
     ORDER BY h.created_at DESC, h.id DESC
     LIMIT ${limit}`);
  return ((r as any).rows ?? []).map((x: any) => ({
    historyId: Number(x.history_id),
    orderId: Number(x.order_id),
    patientName: x.patient_name,
    patientCode: x.patient_code ?? null,
    branchName: x.branch_name ?? null,
    serviceType: x.service_type,
    at: new Date(x.at).toISOString(),
    toName: x.to_name ?? null,
    currentExpertName: x.current_name ?? null,
    backWithMe: Number(x.expert_user_id) === expertUserId,
    status: x.status,
  }));
}
