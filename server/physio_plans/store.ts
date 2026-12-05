// **خطّةُ العلاج الطبيعي للمريض** (ترحيل ١٠٩، §4.cm) — طبقةُ البيانات. القواعدُ في `shared/physio_plans.ts`.
// كلُّ انتقالٍ في معاملةٍ بقفل الصفّ، وتنبيهُه في المعاملة نفسِها (`enqueueStaffEvent`) — ارتدّت ⟵ لا تنبيه.
import { deviceLineKey, variantOf } from "@shared/physio_device_variant";
import { structuredFromRow } from "@shared/physio_exercise_dose";
import { lockOpusPatientFirstTx, onOpusPlanClosingTx } from "../physio_agent/versions";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "../db";
import {
  branches, devices, medicalExams, patients, physioDeviceBranches, physioExercises, physioPlanAssignees, physioPlanDevices, physioPlanMeasures, physioPlanPhaseExercises,
  physioPlanPhases, physioPlanSessionItems, physioPlanSessions, physioPlans, physioPlanSuggestions, physioProtocolDevices, physioProtocolMeasures,
  physioProtocolPhaseExercises, physioProtocolPhases, physioProtocols, systemUsers, type PhysioPlan,
} from "@shared/schema";
import {
  ALREADY_STARTED, canApproveFrom, canReturnFrom, canReviewFrom, canSelfActivate, canSubmitFrom, isPlanAssigneeRole, isPlanEditable, PLAN_NOT_FOUND,
  sessionAdjuncts, sessionAdjunctLines, type PlanStatus,
} from "@shared/physio_plans";
import { centreUseOf, normalizeDose, planLineUse } from "@shared/physio_protocols";
import { isScheduled, planSettingsGaps, settingsReminderText, type SettingsBlocker } from "@shared/physio_device_settings";
import {
  physioSupervisors, SETTINGS_REMINDER_ACTION, SETTINGS_REMINDER_QUIET_MS, settingsReminderInfo, type SettingsReminderInfo,
} from "../physio_protocols/settings_reminders";
import { logAudit } from "../accounting/ledger";
import { readStoredAssessment } from "@shared/physio_initial_assessment";
import { examCautionInputsMissing, examGroupConfirmed, examPrecautions, forbiddenDevices } from "@shared/physio_exam_v2";
import { baghdadTodayYmd } from "@shared/visit_date";
import { PHASE_TEXT_FIELDS, type PhaseInput } from "@shared/physio_exercises";
import {
  diffSummaryLine, planLineFromProtocol, planProtocolDiff, protocolPrecautionsText, type DiffPhase, type PlanDiff,
} from "@shared/physio_plan_diff";
import type { MeasureDef } from "@shared/physio_assessments";
import { withImageUrls } from "../physio_protocols/exercises_store";
import { enqueueStaffEvent } from "../staff_telegram/outbox";
import { PARALLEL_OPUS_CODE, parallelBlockedText } from "@shared/physio_plan_guards";
import { AI_BRAND } from "@shared/ai_brand";

export class PlanError extends Error {
  constructor(public status: number, message: string, public code?: string, public extra?: Record<string, unknown>) { super(message); }
}
/** `isApprover`: مسؤولٌ أو مشرفٌ عام (`canApprovePlans`) — به يُعرف أنّ التعديلَ والإيقافَ والاستبدالَ قرارُ مشرفٍ يُنبَّه به كاتبُ الخطّة (§4.cz). */
export interface Actor { userId: number | null; name: string | null; isApprover?: boolean }

export interface PlanDeviceInput {
  deviceId: number; minutes: number | null;
  parameters: string | null; parametersEn: string | null; note: string | null; noteEn: string | null;
  /** ترحيل ١٢٢ — أساسيٌّ في كلّ جلسة أو مساعدٌ بالتناوب. */
  centreUse: "core" | "adjunct";
  /** §4.dn (ترحيل ١٣١) — الموعدُ الدوريّ: كلّ كم يوماً وكم مرّة؛ يُخرج البندَ من «كلّ جلسة» ومن التناوب. */
  everyDays?: number | null;
  times?: number | null;
  /** ترحيل ٢٣٣ (§4.is) — استعمالُ الجهاز؛ الغائبُ السطرُ الوحيد. */
  variantKey?: string; variantAr?: string | null; variantEn?: string | null;
}
export interface PlanInput {
  titleAr: string; titleEn: string | null;
  goals: string | null; goalsEn: string | null; exercises: string | null; exercisesEn: string | null;
  precautions: string | null; precautionsEn: string | null; notes: string | null; notesEn: string | null;
  sessionsPerWeek: number | null; durationWeeks: number | null; sessionMinutes: number | null;
  /** ترحيل ١٢٣ — عددُ جلسات هذا المريض، والأسابيعُ مشتقّةٌ منه (`normalizeDose`). */
  totalSessions: number | null;
  devices: PlanDeviceInput[];
}

/** الأجهزةُ المتوفّرة في فرع — **صفٌّ غائب = غير متوفّر** (§4.cj). */
async function availableDeviceIds(ex: any, branchId: number): Promise<Set<number>> {
  const rows = await ex.select({ deviceId: physioDeviceBranches.deviceId }).from(physioDeviceBranches)
    .where(and(eq(physioDeviceBranches.branchId, branchId), eq(physioDeviceBranches.available, true)));
  return new Set(rows.map((r: any) => Number(r.deviceId)));
}

/**
 * **الفروعُ التي فيها علاجٌ طبيعيّ** (§4.da، قرارُ المالك: «العلاج الطبيعي فقط في بغداد وذي قار») — مَن فيه جهازٌ متوفّرٌ واحدٌ على الأقلّ.
 * مصدرُه توفّرُ الأجهزة بالفرع (ترحيل ١٠٦) لا اسمُ الفرع: فإن فُتح القسمُ يوماً في فرعٍ ثالث يكفي تفعيلُ أجهزته.
 */
export async function physioOfferingBranchIds(): Promise<Set<number>> {
  const rows = await db.selectDistinct({ branchId: physioDeviceBranches.branchId }).from(physioDeviceBranches)
    .where(eq(physioDeviceBranches.available, true));
  return new Set(rows.map((r) => Number(r.branchId)));
}

async function patientLabel(ex: any, patientId: number, branchId: number): Promise<string> {
  const [p] = await ex.select({ name: patients.name, code: patients.patientCode }).from(patients).where(eq(patients.id, patientId));
  const [b] = await ex.select({ name: branches.name }).from(branches).where(eq(branches.id, branchId));
  return `${p?.name ?? `#${patientId}`}${p?.code ? ` (${p.code})` : ""}${b?.name ? ` — ${b.name}` : ""}`;
}

/** خططُ المريض — أحدثُها أوّلاً، بعدد أجهزتها ومنفّذيها واسمِ بروتوكولها وحالتِه. */
export async function listPatientPlans(patientId: number) {
  return db.select({
    id: physioPlans.id, titleAr: physioPlans.titleAr, titleEn: physioPlans.titleEn, status: physioPlans.status,
    origin: physioPlans.origin, outOfLibrary: physioPlans.outOfLibrary, opusStaleReason: physioPlans.opusStaleReason,
    branchId: physioPlans.branchId, createdByName: physioPlans.createdByName, createdAt: physioPlans.createdAt,
    updatedAt: physioPlans.updatedAt, decidedByName: physioPlans.decidedByName, decidedAt: physioPlans.decidedAt,
    reviewStatus: physioPlans.reviewStatus, reviewedByName: physioPlans.reviewedByName,
    protocolId: physioPlans.protocolId, protocolStatus: physioProtocols.status, protocolTitleAr: physioProtocols.titleAr,
    deviceCount: sql<number>`(SELECT count(*)::int FROM physio_plan_devices d WHERE d.plan_id = "physio_plans"."id")`,
    assignees: sql<string[]>`COALESCE((SELECT array_agg(u.display_name ORDER BY u.display_name) FROM physio_plan_assignees a
      JOIN system_users u ON u.id = a.user_id WHERE a.plan_id = "physio_plans"."id"), '{}')`,
    //  §4.hi — يدويةٌ بجانب خطّة Bionic AI معتمَدة بلا سماح (`parallelBlockOf` بالقاعدة نفسِها).
    parallelBlocked: sql<boolean>`("physio_plans"."origin" <> 'opus' AND "physio_plans"."parallel_permit_at" IS NULL AND EXISTS (SELECT 1 FROM physio_plans o
      WHERE o.patient_id = "physio_plans"."patient_id" AND o.origin = 'opus' AND o.status = 'approved' AND o.id <> "physio_plans"."id"))`,
  }).from(physioPlans).leftJoin(physioProtocols, eq(physioProtocols.id, physioPlans.protocolId))
    .where(eq(physioPlans.patientId, patientId)).orderBy(desc(physioPlans.createdAt));
}

/** **صفحةُ الاعتمادات والمراجعة والمسندة إليّ** — قائمةٌ عبر الفروع (`branchIds` = null للمسؤول). */
export async function listPlans(p: { status?: PlanStatus; reviewAwaiting?: boolean; assigneeUserId?: number; branchIds: number[] | null; excludeOpus?: boolean }) {
  const conds: any[] = [];
  //  خططُ Opus في تبويبها (§4.ha) — لا في «بانتظار الاعتماد» العامّ.
  if (p.excludeOpus) conds.push(sql`${physioPlans.origin} <> 'opus'`);
  if (p.status) conds.push(eq(physioPlans.status, p.status));
  //  «للمراجعة» (§4.cz، و§4.do): بدأها كاتبُها أو عدّلها وتنتظر نظرةَ المشرف — وهي تُنفَّذ.
  if (p.reviewAwaiting) conds.push(and(eq(physioPlans.status, "approved"), eq(physioPlans.reviewStatus, "awaiting")));
  if (p.branchIds) conds.push(p.branchIds.length ? inArray(physioPlans.branchId, p.branchIds) : sql`false`);
  if (p.assigneeUserId) {
    conds.push(sql`EXISTS (SELECT 1 FROM physio_plan_assignees a WHERE a.plan_id = "physio_plans"."id" AND a.user_id = ${p.assigneeUserId})`);
  }
  return db.select({
    id: physioPlans.id, titleAr: physioPlans.titleAr, titleEn: physioPlans.titleEn, status: physioPlans.status, branchId: physioPlans.branchId,
    branchName: branches.name, patientId: physioPlans.patientId, patientName: patients.name, patientCode: patients.patientCode,
    createdByName: physioPlans.createdByName, submittedAt: physioPlans.submittedAt, updatedAt: physioPlans.updatedAt,
    decidedByName: physioPlans.decidedByName, decidedAt: physioPlans.decidedAt, reviewStatus: physioPlans.reviewStatus,
    protocolStatus: physioProtocols.status, origin: physioPlans.origin,
  }).from(physioPlans)
    .innerJoin(patients, eq(patients.id, physioPlans.patientId))
    .leftJoin(branches, eq(branches.id, physioPlans.branchId))
    .leftJoin(physioProtocols, eq(physioProtocols.id, physioPlans.protocolId))
    .where(and(sql`${patients.deletedAt} IS NULL`, ...conds))
    .orderBy(desc(physioPlans.updatedAt)).limit(300);
}

export async function getPlanRow(id: number): Promise<PhysioPlan | null> {
  const [r] = await db.select().from(physioPlans).where(eq(physioPlans.id, id));
  return r ?? null;
}

/** أيّامُ تنفيذ البنود الدوريّة في جلسات الخطّة غير الملغاة — `{ deviceId: ["YYYY-MM-DD", …] }` (§4.dn).
 *  §4.is — **بالسطر**: يُعطى رقمَ الجهاز (السطرُ الوحيد) أو سطراً `{deviceId, variantKey}`، والمفتاحُ `deviceLineKey` — والسطرُ الوحيد مفتاحُه رقمُه كما كان. */
export async function scheduledDoneDates(ex: any, planId: number, deviceIds: (number | { deviceId: number | string; variantKey?: string | null })[], before?: string): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  const lines = deviceIds.map((d) => (typeof d === "number" ? { deviceId: d, variantKey: "" } : { deviceId: Number(d.deviceId), variantKey: variantOf(d.variantKey) }));
  for (const l of lines) out[deviceLineKey(l.deviceId, l.variantKey)] = [];
  if (!lines.length) return out;
  const rows = await ex.select({ deviceId: physioPlanSessionItems.deviceId, variantKey: physioPlanSessionItems.variantKey, date: physioPlanSessions.sessionDate })
    .from(physioPlanSessionItems).innerJoin(physioPlanSessions, eq(physioPlanSessions.id, physioPlanSessionItems.sessionId))
    .where(and(eq(physioPlanSessions.planId, planId), isNull(physioPlanSessions.cancelledAt), eq(physioPlanSessionItems.done, true),
      inArray(physioPlanSessionItems.deviceId, Array.from(new Set(lines.map((l) => l.deviceId)))), ...(before ? [sql`${physioPlanSessions.sessionDate} <= ${before}`] : [])));
  for (const r of rows) out[deviceLineKey(Number(r.deviceId), r.variantKey)]?.push(String(r.date).slice(0, 10));
  return out;
}

/** §4.hr — أيّامُ تنفيذ الموجات الصادمة للمريض (جلساتٌ غير ملغاة، آخرُ تسعين يوماً) — لشاشة التنفيذ تحجب بها الحراريَّ في يومٍ منها. */
export async function shockwaveDaysOf(patientId: number): Promise<string[]> {
  const rows = (((await db.execute(sql`SELECT DISTINCT s.session_date::text AS d FROM physio_plan_session_items i
      JOIN physio_plan_sessions s ON s.id = i.session_id JOIN devices dv ON dv.id = i.device_id
     WHERE s.patient_id = ${patientId} AND s.cancelled_at IS NULL AND i.done AND dv.code = 'shockwaves'
       AND s.session_date >= (now() AT TIME ZONE 'Asia/Baghdad')::date - 90`)) as any).rows ?? []) as { d: string }[];
  return rows.map((r) => String(r.d).slice(0, 10)).sort();
}

/** الخطّةُ كاملة: أجهزتُها بأسمائها وتوفّرِها في فرع الخطّة، ومنفّذوها، وبروتوكولُها وحالتُه، والمريضُ والفرع. */
export async function getPlan(id: number) {
  const plan = await getPlanRow(id);
  if (!plan) return null;
  const avail = await availableDeviceIds(db, plan.branchId);
  const lines = await db.select({
    id: physioPlanDevices.id, deviceId: physioPlanDevices.deviceId, minutes: physioPlanDevices.minutes,
    parameters: physioPlanDevices.parameters, parametersEn: physioPlanDevices.parametersEn,
    note: physioPlanDevices.note, noteEn: physioPlanDevices.noteEn, displayOrder: physioPlanDevices.displayOrder,
    centreUse: physioPlanDevices.centreUse, everyDays: physioPlanDevices.everyDays, times: physioPlanDevices.times,
    visitsFrom: physioPlanDevices.visitsFrom, visitsTo: physioPlanDevices.visitsTo,
    variantKey: physioPlanDevices.variantKey, variantAr: physioPlanDevices.variantAr, variantEn: physioPlanDevices.variantEn,
    code: devices.code, nameAr: devices.nameAr, nameEn: devices.nameEn,
  }).from(physioPlanDevices).innerJoin(devices, eq(devices.id, physioPlanDevices.deviceId))
    .where(eq(physioPlanDevices.planId, id)).orderBy(asc(physioPlanDevices.displayOrder), asc(devices.displayOrder));
  //  **دورُ المساعد في الجلسة القادمة** (ترحيل ١٢٢) — بالقاعدة نفسِها التي يحكم بها «إنهاء الجلسة».
  const [{ n: sessionsSoFar }] = await db.select({ n: sql<number>`count(*)::int` }).from(physioPlanSessions)
    .where(and(eq(physioPlanSessions.planId, id), isNull(physioPlanSessions.cancelledAt)));
  const rotation = sessionAdjuncts(lines.map((l) => ({ ...l, deviceId: Number(l.deviceId) })), Number(sessionsSoFar));
  const assignees = await db.select({ userId: physioPlanAssignees.userId, name: systemUsers.displayName, role: systemUsers.role })
    .from(physioPlanAssignees).innerJoin(systemUsers, eq(systemUsers.id, physioPlanAssignees.userId))
    .where(eq(physioPlanAssignees.planId, id)).orderBy(asc(systemUsers.displayName));
  const [protocol] = plan.protocolId
    ? await db.select({ id: physioProtocols.id, titleAr: physioProtocols.titleAr, titleEn: physioProtocols.titleEn, status: physioProtocols.status, code: physioProtocols.code })
      .from(physioProtocols).where(eq(physioProtocols.id, plan.protocolId))
    : [null];
  const [patient] = await db.select({ id: patients.id, name: patients.name, code: patients.patientCode, age: patients.age })
    .from(patients).where(eq(patients.id, plan.patientId));
  const [branch] = await db.select({ name: branches.name }).from(branches).where(eq(branches.id, plan.branchId));
  return {
    ...plan, branchName: branch?.name ?? null, patient: patient ?? null, protocol: protocol ?? null,
    devices: lines.map((l) => ({ ...l, centreUse: planLineUse(l.centreUse), availableInBranch: avail.has(Number(l.deviceId)) })),
    rotation: { sessionsSoFar: Number(sessionsSoFar), turnDeviceId: rotation.turnDeviceId, turnKey: sessionAdjunctLines(lines.map((l) => ({ ...l, deviceId: Number(l.deviceId) })), Number(sessionsSoFar)).turnKey },
    //  §4.dn — **أيّامُ تنفيذ كلّ بندٍ دوريّ** في جلسات الخطّة غير الملغاة: منها تحسب شاشةُ التنفيذ هل حان موعدُه بتاريخ الجلسة (`scheduleState`).
    scheduleHistory: await scheduledDoneDates(db, id, lines.filter((l) => isScheduled(l))),
    //  §4.hr — **أيّامُ الموجات الصادمة للمريض** (في أيّ خطّة، جلساتٌ غير ملغاة، آخرُ تسعين يوماً): يومٌ منها لا تُعلَّم فيه الأجهزةُ الحرارية.
    shockwaveDays: await shockwaveDaysOf(plan.patientId),
    assignees,
    //  ترحيل ١٢٣ (§4.dd) — نسخةُ المريض من مراحل البروتوكول وتمارينها، والأجهزةُ المساعدة التي يقترحها بروتوكولُها (يختار منها الأخصائيّ).
    phases: await getPlanPhases(id),
    protocolAdjuncts: plan.protocolId ? await protocolAdjuncts(plan.protocolId, avail) : [],
    //  §4.do — **مقاييسُ هذه الخطّة** (لها إن عُدّلت لمريضها، وإلّا مقاييسُ بروتوكولها)، **وما تختلف به عن البروتوكول كما هو الآن**.
    measures: await effectiveMeasures(plan),
    protocolDiff: await planDiffFor(plan),
  };
}

// ══ مقاييسُ الخطّة، وما تختلف به الخطّةُ عن بروتوكولها الآن (ترحيل ١٣٢، §4.do) ═══════════════════════════════════════════
const measureDef = (r: any): MeasureDef => ({
  code: r.code, nameAr: r.nameAr, nameEn: r.nameEn, unitAr: r.unitAr, unitEn: r.unitEn,
  min: Number(r.minValue), max: Number(r.maxValue), higherIsBetter: r.higherIsBetter,
});

/** مقاييسُ بروتوكولٍ بأرقامها (الأعمدةُ `numeric` تصل نصّاً). */
export async function protocolMeasureDefs(protocolId: number | null, ex: any = db): Promise<MeasureDef[]> {
  if (!protocolId) return [];
  const rows = await ex.select().from(physioProtocolMeasures).where(eq(physioProtocolMeasures.protocolId, protocolId))
    .orderBy(asc(physioProtocolMeasures.displayOrder), asc(physioProtocolMeasures.id));
  return rows.map(measureDef);
}

/** مقاييسُ خطّةٍ عُدّلت لمريضها. */
export async function planOwnMeasures(planId: number, ex: any = db): Promise<MeasureDef[]> {
  const rows = await ex.select().from(physioPlanMeasures).where(eq(physioPlanMeasures.planId, planId))
    .orderBy(asc(physioPlanMeasures.displayOrder), asc(physioPlanMeasures.id));
  return rows.map(measureDef);
}

/** **مقاييسُ الخطّة الفعّالة** — لها إن عُدّلت لمريضها (`measuresOwn`)، وإلّا مقاييسُ بروتوكولها الآن، وبلا بروتوكول لا شيء. */
export async function effectiveMeasures(plan: Pick<PhysioPlan, "id" | "protocolId" | "measuresOwn">, ex: any = db): Promise<MeasureDef[]> {
  return plan.measuresOwn ? planOwnMeasures(plan.id, ex) : protocolMeasureDefs(plan.protocolId, ex);
}

/** مراحلُ بتمارينها للمقارنة — بلا صور. */
async function phasesForDiff(ex: any, owner: { planId: number } | { protocolId: number }): Promise<DiffPhase[]> {
  const isPlan = "planId" in owner;
  const P: any = isPlan ? physioPlanPhases : physioProtocolPhases;
  const L: any = isPlan ? physioPlanPhaseExercises : physioProtocolPhaseExercises;
  const phases = await ex.select().from(P).where(isPlan ? eq(P.planId, owner.planId) : eq(P.protocolId, (owner as any).protocolId))
    .orderBy(asc(P.position));
  if (!phases.length) return [];
  const links = await ex.select({ link: L, nameAr: physioExercises.nameAr, nameEn: physioExercises.nameEn })
    .from(L).innerJoin(physioExercises, eq(physioExercises.id, L.exerciseId))
    .where(inArray(L.phaseId, phases.map((p: any) => p.id))).orderBy(asc(L.position), asc(L.id));
  return phases.map((p: any) => ({
    ...p,
    exercises: links.filter((l: any) => l.link.phaseId === p.id)
      .map((l: any) => ({ ...l.link, exercise: { nameAr: l.nameAr, nameEn: l.nameEn } })),
  }));
}

/**
 * **ما تختلف به الخطّةُ عن بروتوكولها كما هو الآن** — والمرجعُ «البروتوكولُ الذي عدّله المشرفُ آخرَ مرّة» (قرارُ المالك): بحالته ومَن عدّله
 * ومتى، وهل عُدّل بعد نسخ الخطّة منه (فبعضُ الفروق منه لا من كاتب الخطّة). وخطّةٌ بلا بروتوكول ⟵ `null`.
 */
export async function planDiffFor(plan: PhysioPlan, ex: any = db): Promise<{
  diff: PlanDiff; changedSinceCopy: boolean;
  reference: { status: string; updatedAt: Date | null; updatedByName: string | null; approvedAt: Date | null; approvedByName: string | null };
} | null> {
  if (!plan.protocolId) return null;
  const [pr] = await ex.select().from(physioProtocols).where(eq(physioProtocols.id, plan.protocolId));
  if (!pr) return null;
  const protoLines = await ex.select({ line: physioProtocolDevices, code: devices.code, nameAr: devices.nameAr, nameEn: devices.nameEn })
    .from(physioProtocolDevices).innerJoin(devices, eq(devices.id, physioProtocolDevices.deviceId))
    .where(eq(physioProtocolDevices.protocolId, pr.id)).orderBy(asc(physioProtocolDevices.displayOrder));
  const planLines = await ex.select({ line: physioPlanDevices, code: devices.code, nameAr: devices.nameAr, nameEn: devices.nameEn })
    .from(physioPlanDevices).innerJoin(devices, eq(devices.id, physioPlanDevices.deviceId))
    .where(eq(physioPlanDevices.planId, plan.id)).orderBy(asc(physioPlanDevices.displayOrder));
  const flat = (r: any) => ({ ...r.line, code: r.code, nameAr: r.nameAr, nameEn: r.nameEn });
  const diff = planProtocolDiff(
    { ...plan, devices: planLines.map(flat), phases: await phasesForDiff(ex, { planId: plan.id }),
      measures: plan.measuresOwn ? await planOwnMeasures(plan.id, ex) : null },
    { ...pr, devices: protoLines.map(flat), phases: await phasesForDiff(ex, { protocolId: pr.id }), measures: await protocolMeasureDefs(pr.id, ex) },
    await availableDeviceIds(ex, plan.branchId),
  );
  return {
    diff,
    changedSinceCopy: Boolean(plan.protocolCopiedAt && pr.updatedAt && new Date(pr.updatedAt) > new Date(plan.protocolCopiedAt)),
    reference: { status: pr.status, updatedAt: pr.updatedAt ?? null, updatedByName: pr.updatedByName ?? null,
      approvedAt: pr.approvedAt ?? null, approvedByName: pr.approvedByName ?? null },
  };
}

// ══ إعداداتُ الجهاز الناقصة في البروتوكول — تذكيرُ المشرف (§4.dq — ٢٠٢٦-١٠-١٢) ═══════════════════════════════════════════
export interface PlanSettingsGaps { gaps: SettingsBlocker[]; supervisors: { id: number; name: string }[]; reminder: SettingsReminderInfo }

/**
 * **ما ينقص بروتوكولَ الخطّة من إعدادات أجهزةٍ فيها** (الموجاتُ الصادمة: النوعُ والشدّةُ والتردّدُ والنبضات — §4.dn)، ومَن يُذكَّر، وآخرُ تذكير.
 * لا شيءَ لخطّةٍ بلا بروتوكول، ولا لبروتوكولٍ مكتمل، ولا لجهازٍ أُزيل من الخطّة.
 */
export async function planSettingsGapsFor(plan: PhysioPlan, ex: any = db): Promise<PlanSettingsGaps | null> {
  if (!plan.protocolId) return null;
  const protoLines = await ex.select({ code: devices.code, nameAr: devices.nameAr, nameEn: devices.nameEn, params: physioProtocolDevices.params,
    centreUse: physioProtocolDevices.centreUse, evidence: physioProtocolDevices.evidence })
    .from(physioProtocolDevices).innerJoin(devices, eq(devices.id, physioProtocolDevices.deviceId))
    .where(eq(physioProtocolDevices.protocolId, plan.protocolId)).orderBy(asc(physioProtocolDevices.displayOrder));
  const planCodes = (await ex.select({ code: devices.code }).from(physioPlanDevices).innerJoin(devices, eq(devices.id, physioPlanDevices.deviceId))
    .where(eq(physioPlanDevices.planId, plan.id))).map((r: any) => r.code);
  const gaps = planSettingsGaps(protoLines, planCodes);
  if (!gaps.length) return null;
  return { gaps, supervisors: await physioSupervisors(ex), reminder: await settingsReminderInfo(plan.protocolId, ex) };
}

/** مفتاحُ القفل الاستشاريّ لتذكيرات البروتوكول — مع رقمه، فضغطتان متزامنتان على البروتوكول نفسِه تمرّان واحدةً بعد واحدة. */
const SETTINGS_REMINDER_LOCK = 7031;

/**
 * **«ذكّر المشرف»** — يصل المشرفين العامّين (غيرَ مَن ضغط) في تلغرامهم بالجهاز وخاناته والبروتوكول ومَن ذكّر ولأيّ مريض، **وسطرُ التدقيق على البروتوكول
 * في المعاملة نفسِها** (منه يراه المشرفُ في صفحته، ومنه تُحسب العشرُ دقائق). **تحت قفلٍ على البروتوكول** (مراجعةُ Codex): ضغطتان متزامنتان لا ترسلان
 * تذكيرين؛ **وإن لم يُكتب صفُّ الإرسال لا يُقال «أُرسل»** ولا يُسجَّل (٥٠٣). و`viaTelegram`: هل ربط أحدُهم تلغرامَه وفعّل النوع — وإلّا يُقال إنّه في صفحة البروتوكول وحدها.
 */
export async function remindPlanSettings(plan: PhysioPlan, actor: Actor, meta: { ip?: string | null; userAgent?: string | null } = {}):
  Promise<{ sent: boolean; gaps: SettingsBlocker[]; to: string[]; viaTelegram: boolean }> {
  if (!plan.protocolId) throw new PlanError(409, "خطّةٌ بلا بروتوكول — لا تذكيرَ لازم");
  const protocolId = plan.protocolId;
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${SETTINGS_REMINDER_LOCK}, ${protocolId})`);
    const g = await planSettingsGapsFor(plan, tx);
    if (!g) throw new PlanError(409, "إعداداتُ أجهزة هذه الخطّة مكتملةٌ في البروتوكول — لا تذكيرَ لازم");
    const targets = g.supervisors.filter((u) => u.id !== actor.userId);
    if (!targets.length) throw new PlanError(409, "لا مشرفَ عامّاً غيرك يُذكَّر — أدخلها من صفحة البروتوكول");
    const ids = targets.map((u) => u.id);
    const [{ n: linked }] = (await tx.execute(sql`SELECT count(*)::int AS n FROM staff_telegram_links l
      JOIN staff_notification_prefs p ON p.user_id = l.user_id AND p.event_type = 'physio_plan_pending'
      WHERE l.user_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`)).rows as { n: number }[];
    const base = { gaps: g.gaps, to: targets.map((u) => u.name), viaTelegram: Number(linked) > 0 };
    const recent = g.reminder.lastAt && Date.now() - new Date(g.reminder.lastAt).getTime() < SETTINGS_REMINDER_QUIET_MS;
    if (recent) return { sent: false, ...base };
    const [pr] = await tx.select({ titleAr: physioProtocols.titleAr }).from(physioProtocols).where(eq(physioProtocols.id, protocolId));
    const queued = await enqueueStaffEvent(tx, {
      event: "physio_plan_pending", targetUserIds: ids, excludeUserId: actor.userId,
      text: settingsReminderText({ protocolTitle: pr?.titleAr ?? "", gaps: g.gaps, byName: actor.name, patient: await patientLabel(tx, plan.patientId, plan.branchId) }),
      linkPath: `/physio/protocols/${protocolId}`,
    });
    if (!queued) throw new PlanError(503, "تعذّر إرسال التذكير الآن — حاول ثانيةً بعد قليل");
    await logAudit({ entityType: "physio_protocol", entityId: protocolId, action: SETTINGS_REMINDER_ACTION, userId: actor.userId, userName: actor.name,
      newValues: { planId: plan.id, to: base.to, gaps: g.gaps.map((x) => ({ code: x.code, missing: x.missing.map((m) => m.ar) })) },
      notes: `تذكيرُ المشرف بإعدادات الجهاز — من خطّة #${plan.id}`, ipAddress: meta.ip ?? null, userAgent: meta.userAgent ?? null, tx });
    return { sent: true, ...base };
  });
}

/**
 * **مقاييسُ الخطّة لمريضها** (§4.do — «تغيير المقاييس … مرونة عالية جداً»): تُستبدل كاملةً وتصير للخطّة (`measuresOwn`)، أو تعود إلى مقاييس
 * بروتوكولها (`list` = null). وحالةُ الخطّة والمراجعةُ والتنبيهُ بقاعدة كلّ تعديل. والتقييماتُ السابقة لقطاتٌ بتعريف يومها فلا تتغيّر.
 */
export async function setPlanMeasures(id: number, list: MeasureDef[] | null, nextStatus: NextStatus, actor: Actor) {
  return db.transaction(async (tx) => {
    const before = await lockPlan(tx, id);
    if (!isPlanEditable(before.status)) throw new PlanError(409, "الخطّةُ منتهية — لا تُعدَّل");
    if (list === null && !before.protocolId) throw new PlanError(409, "خطّةٌ بلا بروتوكول — لا مقاييسَ تعود إليها");
    const old = await effectiveMeasures(before, tx);
    await tx.delete(physioPlanMeasures).where(eq(physioPlanMeasures.planId, id));
    if (list?.length) {
      await tx.insert(physioPlanMeasures).values(list.map((m, i) => ({
        planId: id, code: m.code, nameAr: m.nameAr, nameEn: m.nameEn, unitAr: m.unitAr, unitEn: m.unitEn,
        minValue: String(m.min), maxValue: String(m.max), higherIsBetter: m.higherIsBetter, displayOrder: i,
      })));
    }
    const r = await applyPlanEdit(tx, before, { measuresOwn: list !== null }, nextStatus, actor);
    await notifyPlanEdit(tx, r, actor);
    return { before: { measuresOwn: before.measuresOwn, measures: old }, after: r.after, backToReview: r.backToReview };
  });
}

/**
 * **الأجهزةُ المساعدة التي يقترحها البروتوكول** (§4.dd — «الأجهزةُ على مريض مريض»، سليم): لا تدخل الخطّةَ تلقائياً — يؤشّر الأخصائيُّ منها ما يناسب
 * هذا المريض فيدخل بإعداداته الأولى، والتناوبُ بين المؤشَّر وحده. المتوفّرةُ في فرع الخطّة وحدها.
 */
async function protocolAdjuncts(protocolId: number, avail: Set<number>) {
  const rows = await db.select({ line: physioProtocolDevices, code: devices.code, nameAr: devices.nameAr, nameEn: devices.nameEn })
    .from(physioProtocolDevices).innerJoin(devices, eq(devices.id, physioProtocolDevices.deviceId))
    .where(eq(physioProtocolDevices.protocolId, protocolId)).orderBy(asc(physioProtocolDevices.displayOrder));
  return rows.filter((r) => centreUseOf(r.line) === "adjunct" && avail.has(Number(r.line.deviceId)))
    .map((r) => ({ ...planLineFromProtocol(r.line, r.code), code: r.code, nameAr: r.nameAr, nameEn: r.nameEn }));
}

/** مراحلُ الخطّة بترتيبها، ولكلٍّ تمارينُها بجرعتها **والبطاقةُ كاملةً بصورها** — بشكل مراحل البروتوكول نفسِه (`getPhases`). */
export async function getPlanPhases(planId: number, ex: any = db) {
  const phases = await ex.select().from(physioPlanPhases).where(eq(physioPlanPhases.planId, planId)).orderBy(asc(physioPlanPhases.position));
  if (!phases.length) return [];
  const links = await ex.select({ link: physioPlanPhaseExercises, exercise: physioExercises })
    .from(physioPlanPhaseExercises)
    .innerJoin(physioExercises, eq(physioExercises.id, physioPlanPhaseExercises.exerciseId))
    .where(inArray(physioPlanPhaseExercises.phaseId, phases.map((p: any) => p.id)))
    .orderBy(asc(physioPlanPhaseExercises.position), asc(physioPlanPhaseExercises.id));
  return phases.map((p: any) => ({
    ...p,
    exercises: links.filter((l: any) => l.link.phaseId === p.id).map((l: any) => ({
      exerciseId: l.exercise.id,
      sets: l.link.sets, reps: l.link.reps, holdSeconds: l.link.holdSeconds, restSeconds: l.link.restSeconds,
      doseNote: l.link.doseNote, doseNoteEn: l.link.doseNoteEn, note: l.link.note, noteEn: l.link.noteEn,
      //  §4.hx — تعليماتٌ معدَّلة لقيدٍ في المعاينة تحلّ محلَّ تعليمات البطاقة (ورقةُ البيت وPDF تلغرام منها).
      adaptedAr: l.link.adaptedAr ?? null,
      //  §4.ib — جرعةُ الزيارة وتكرارُ البيت قرارٌ منظّم (ورقةُ البيت تطبع تكرارَ البيت، و«لا بيت» لا يُختار افتراضاً).
      ...structuredFromRow(l.link),
      exercise: { ...l.exercise, images: withImageUrls(l.exercise.images) },
    })),
  }));
}

/**
 * **نسخُ مراحل البروتوكول وتمارينها إلى الخطّة** (ترحيل ١٢٣، §4.dd) — عند فتحها أو تغيير نوعها. ثمّ هي للمريض: يعدّلها الأخصائيُّ
 * (التمارين والتكرارات والجرعة ونطاقُ الجلسات) ولا يمسّ البروتوكول، ولا يمسّها تعديلُ البروتوكول بعدها.
 */
async function copyProtocolPhases(tx: any, protocolId: number, planId: number) {
  const phases = await tx.select().from(physioProtocolPhases).where(eq(physioProtocolPhases.protocolId, protocolId))
    .orderBy(asc(physioProtocolPhases.position));
  if (!phases.length) return;
  const links = await tx.select().from(physioProtocolPhaseExercises)
    .where(inArray(physioProtocolPhaseExercises.phaseId, phases.map((p: any) => p.id)))
    .orderBy(asc(physioProtocolPhaseExercises.position), asc(physioProtocolPhaseExercises.id));
  for (const { id: phaseId, protocolId: _p, ...ph } of phases) {
    const [row] = await tx.insert(physioPlanPhases).values({ ...ph, planId }).returning({ id: physioPlanPhases.id });
    const mine = links.filter((l: any) => l.phaseId === phaseId);
    if (mine.length) {
      await tx.insert(physioPlanPhaseExercises).values(mine.map(({ id: _i, phaseId: _ph, ...l }: any) => ({ ...l, phaseId: row.id })));
    }
  }
}

/** **مراحلُ الخطّة تُستبدل كاملة** — بقاعدة مراحل البروتوكول نفسِها: التمرينُ من المكتبة غيرُ مؤرشفٍ إلّا ما كان فيها من قبل. */
async function writePlanPhases(tx: any, planId: number, phases: PhaseInput[]) {
  const old = await tx.select({ id: physioPlanPhases.id }).from(physioPlanPhases).where(eq(physioPlanPhases.planId, planId));
  const had = new Set<number>(old.length
    ? (await tx.select({ e: physioPlanPhaseExercises.exerciseId }).from(physioPlanPhaseExercises)
      .where(inArray(physioPlanPhaseExercises.phaseId, old.map((o: any) => o.id)))).map((r: any) => Number(r.e))
    : []);
  const ids = Array.from(new Set(phases.flatMap((p) => p.exercises.map((e) => e.exerciseId))));
  if (ids.length) {
    const found = await tx.select({ id: physioExercises.id, isArchived: physioExercises.isArchived }).from(physioExercises)
      .where(inArray(physioExercises.id, ids));
    if (found.length !== ids.length) throw new PlanError(400, "تمرينٌ غير موجود في المكتبة");
    if (found.some((f: any) => f.isArchived && !had.has(Number(f.id)))) throw new PlanError(400, "تمرينٌ مؤرشف لا يُضاف إلى مرحلة");
  }
  await tx.delete(physioPlanPhases).where(eq(physioPlanPhases.planId, planId));
  for (let i = 0; i < phases.length; i++) {
    const p = phases[i];
    const values: Record<string, unknown> = { planId, position: i + 1, nameAr: p.nameAr, nameEn: p.nameEn,
      sessionFrom: p.sessionFrom ?? null, sessionTo: p.sessionTo ?? null };
    for (const f of PHASE_TEXT_FIELDS) { values[f] = p[f] ?? null; values[`${f}En`] = p[`${f}En`] ?? null; }
    const [row] = await tx.insert(physioPlanPhases).values(values as any).returning({ id: physioPlanPhases.id });
    if (p.exercises.length) {
      await tx.insert(physioPlanPhaseExercises).values(p.exercises.map((e, j) => ({ ...e, phaseId: row.id, position: j })));
    }
  }
}

/**
 * **خطّةٌ جديدة** — مسوّدة. من بروتوكولٍ ⟵ تمتلئ منه بنصوصه باللغتين وجرعته، **وأجهزتُه الموصى بها والاختيارية المتوفّرةُ في الفرع وحدها**
 * (غيرُ الموصى به لا يُنقل). وبلا بروتوكول ⟵ خطّةٌ فارغة بعنوانها.
 */
/** **ما تمتلئ به الخطّةُ من بروتوكول** — نصوصُه باللغتين وجرعتُه، والموانعُ والاحتياطاتُ معاً، وأجهزتُه الموصى بها والاختيارية المتوفّرةُ في الفرع وحدها. */
async function protocolFill(tx: any, protocolId: number, branchId: number) {
  const [pr] = await tx.select().from(physioProtocols).where(eq(physioProtocols.id, protocolId));
  if (!pr || pr.isArchived) throw new PlanError(404, "البروتوكول غير موجود");
  const base = {
    protocolId: pr.id, titleAr: pr.titleAr, titleEn: pr.titleEn,
    goals: pr.goals, goalsEn: pr.goalsEn, exercises: pr.exercises, exercisesEn: pr.exercisesEn,
    precautions: protocolPrecautionsText(pr, "ar"), precautionsEn: protocolPrecautionsText(pr, "en"),
    sessionsPerWeek: pr.sessionsPerWeek, durationWeeks: pr.durationWeeks, sessionMinutes: pr.sessionMinutes,
    totalSessions: pr.totalSessions,
    //  §4.do — متى امتلأت من البروتوكول: تعديلُ المشرف البروتوكولَ بعده يُذكر بجانب الفروق. والمقاييسُ تتبع البروتوكولَ الجديد.
    protocolCopiedAt: new Date(), measuresOwn: false,
  };
  const avail = await availableDeviceIds(tx, branchId);
  //  **«استعمالُ المركز» يحكم لا درجةُ الدليل** (ترحيل ١٢٢، §4.cx): «لا يُستخدم» لا يدخل، والأساسيُّ والمساعدُ يدخلان بدورهما —
  //  **وإعداداتُ الجهاز** (`params`) تُكتب سطراً أوّلَ في «المعاملات» فيراها الأخصائيُّ ويعدّلها لهذا المريض.
  const rows = await tx.select({ line: physioProtocolDevices, code: devices.code }).from(physioProtocolDevices)
    .innerJoin(devices, eq(devices.id, physioProtocolDevices.deviceId))
    .where(eq(physioProtocolDevices.protocolId, pr.id)).orderBy(asc(physioProtocolDevices.displayOrder));
  const lines: PlanDeviceInput[] = rows
    .filter((r: any) => centreUseOf(r.line) !== "not_used" && avail.has(Number(r.line.deviceId)))
    .map((r: any) => planLineFromProtocol(r.line, r.code));
  return { base, lines };
}

const planDeviceRow = (planId: number, l: PlanDeviceInput, i: number) => ({
  planId, deviceId: l.deviceId, minutes: l.minutes, parameters: l.parameters, parametersEn: l.parametersEn,
  note: l.note, noteEn: l.noteEn, centreUse: l.centreUse, everyDays: l.everyDays ?? null, times: l.times ?? null, displayOrder: i,
  variantKey: variantOf(l.variantKey), variantAr: l.variantAr ?? null, variantEn: l.variantEn ?? null,
});

export async function createPlan(p: {
  patientId: number; branchId: number; protocolId: number | null; titleAr: string | null; actor: Actor;
}): Promise<PhysioPlan> {
  return db.transaction(async (tx) => {
    const { base, lines } = p.protocolId ? await protocolFill(tx, p.protocolId, p.branchId) : { base: {} as any, lines: [] as any[] };
    const titleAr = (p.titleAr ?? base.titleAr ?? "").trim();
    if (!titleAr) throw new PlanError(400, "اختر بروتوكولاً أو اكتب عنوانَ الخطّة");
    const [row] = await tx.insert(physioPlans).values({
      ...base, titleAr, patientId: p.patientId, branchId: p.branchId, status: "draft",
      createdBy: p.actor.userId, createdByName: p.actor.name, updatedBy: p.actor.userId, updatedByName: p.actor.name,
    }).returning();
    //  **الأساسيُّ وحده يدخل** (§4.dd — «الأجهزةُ على مريض مريض»): المساعدُ يؤشّره الأخصائيُّ لمريضه من «الأجهزة المساعدة» في المحرّر.
    const core = lines.filter((l: PlanDeviceInput) => l.centreUse === "core");
    if (core.length) {
      await tx.insert(physioPlanDevices).values(core.map((l: PlanDeviceInput, i: number) => planDeviceRow(row.id, l, i)));
    }
    if (p.protocolId) await copyProtocolPhases(tx, p.protocolId, row.id);
    return row;
  });
}

/**
 * **قبولُ اقتراح المساعد** (§4.co) — يفتح مسوّدةً من البروتوكول المختار كما يفعل «خطة جديدة»، ثمّ يطبّق ما قبله الخادمُ من الاقتراح:
 * الأجهزةُ الباقيةُ ودقائقُها، والجرعة، وملاحظاتُ المريض. **وتقاطعٌ مع البروتوكول الآن** — جهازٌ أُزيل من البروتوكول أو من فرعه بعد الاقتراح لا يعود،
 * ودقائقُ أكثرُ من البروتوكول الآن تُنزَل إليه. ومرّةً واحدة لكلّ اقتراح.
 */
export async function createPlanFromSuggestion(suggestionId: number, actor: Actor): Promise<PhysioPlan> {
  return db.transaction(async (tx) => {
    const [sg] = await tx.select().from(physioPlanSuggestions).where(eq(physioPlanSuggestions.id, suggestionId)).for("update");
    if (!sg) throw new PlanError(404, "الاقتراح غير موجود");
    if (sg.planId || sg.acceptedAt) throw new PlanError(409, "فُتحت خطّةٌ من هذا الاقتراح من قبل");
    const { base, lines } = await protocolFill(tx, sg.protocolId, sg.branchId);
    const r = sg.result as any;
    const want = new Map<number, number | null>((Array.isArray(r?.devices) ? r.devices : []).map((d: any) => [Number(d.deviceId), d.minutes == null ? null : Number(d.minutes)]));
    //  **البوّابةُ الحتمية عند الفتح أيضاً** (§4.gz، مراجعةُ Codex على #770): المعاينةُ قد تُنقَّح بعد الاقتراح — فما تمنعه
    //  آخرُ معاينةٍ حيّة الآن لا يدخل الخطّة ولو كان في الاقتراح.
    const banned = await examForbiddenDeviceIds(tx, sg.patientId);
    //  §4.hd — والمعاينةُ ذات التشخيص الحرّ بلا مجموعةٍ مؤكَّدة الآن لا تفتح خطّةً من اقتراحٍ سابق.
    if (await latestExamGroupUnconfirmed(tx, sg.patientId)) throw new PlanError(409, "أكمل مجموعةَ التشخيص وحالتَها في المعاينة", "exam_group_unconfirmed");
    banned.forEach((id) => want.delete(id));
    //  §4.hd (المراجعة) — ومدخلاتُ سلامة التمرين بأجهزة الخطّة وبروتوكولها (الإبرُ ⟵ كبتُ المناعة، والشديدُ ⟵ حاصراتُ بيتا والرجفانُ والوزن).
    const caution = await latestExamCautionMissing(tx, sg.patientId, Array.from(want.keys()), sg.protocolId);
    if (caution) throw new PlanError(409, caution.text, "exam_caution_inputs_missing");
    if (want.size === 0 && Array.isArray(r?.devices) && r.devices.length) {
      throw new PlanError(409, "أجهزةُ هذا الاقتراح كلُّها ممنوعةٌ لهذا المريض بآخر معاينة — اطلب اقتراحاً جديداً");
    }
    const kept = lines.filter((l: PlanDeviceInput) => want.has(Number(l.deviceId))).map((l: PlanDeviceInput) => {
      const m = want.get(Number(l.deviceId));
      return { ...l, minutes: m == null ? l.minutes : l.minutes == null ? m : Math.min(m, l.minutes) };
    });
    const capDose = (v: unknown, cap: number | null) => {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1) return cap;
      return cap == null ? n : Math.min(n, cap);
    };
    //  عددُ الجلسات (ترحيل ١٢٣): يبقى عددَ البروتوكول، وإن خفّض المساعدُ جلساتِ الأسبوع أو الأسابيع فلا يتجاوز حاصلَهما.
    const spw = capDose(r?.dose?.sessionsPerWeek, base.sessionsPerWeek);
    const weeks = capDose(r?.dose?.durationWeeks, base.durationWeeks);
    const lowered = spw !== base.sessionsPerWeek || weeks !== base.durationWeeks;
    const total = lowered && spw && weeks ? Math.min(base.totalSessions ?? Number.POSITIVE_INFINITY, spw * weeks) : base.totalSessions;
    //  الفحصُ الشامل (٢٠٢٦-١٢-٠١) — **سطورُ الاحتياط الإلزامية من المعاينة** (الجرحُ خارج المنطقة بموضعه، وإذنُ الطبيب للضغط بعد الجلطة، والروبوتُ
    //  مع القرحة): هي ما حلّ محلَّ منع الجهاز في هذه الحالات (§4.hn)، فتُكتب في احتياطات الخطّة كما تكتبها بوّاباتُ Bionic AI — لكلّ خطّة، أو حين يبقى جهازُها.
    const keptCodes = kept.length ? (await tx.select({ code: devices.code }).from(devices)
      .where(inArray(devices.id, kept.map((l: PlanDeviceInput) => Number(l.deviceId))))).map((x: any) => String(x.code)) : [];
    const pre = await latestExamPrecautions(tx, sg.patientId, keptCodes);
    const withPre = (text: string | null, lines: string[]) => (lines.length ? [text?.trim() || null, ...lines.map((l) => `• ${l}`)].filter(Boolean).join("\n") : text);
    const [row] = await tx.insert(physioPlans).values({
      ...base, precautions: withPre(base.precautions, pre.map((x) => x.ar)), precautionsEn: withPre(base.precautionsEn, pre.map((x) => x.en)),
      patientId: sg.patientId, branchId: sg.branchId, status: "draft", origin: "suggest",
      ...normalizeDose({ sessionsPerWeek: spw, durationWeeks: weeks, totalSessions: total }),
      sessionMinutes: capDose(r?.dose?.sessionMinutes, base.sessionMinutes),
      notes: typeof r?.notesAr === "string" && r.notesAr.trim() ? r.notesAr.trim() : null,
      notesEn: typeof r?.notesEn === "string" && r.notesEn.trim() ? r.notesEn.trim() : null,
      createdBy: actor.userId, createdByName: actor.name, updatedBy: actor.userId, updatedByName: actor.name,
    }).returning();
    if (kept.length) {
      await tx.insert(physioPlanDevices).values(kept.map((l: PlanDeviceInput, i: number) => planDeviceRow(row.id, l, i)));
    }
    await copyProtocolPhases(tx, sg.protocolId, row.id);
    await tx.update(physioPlanSuggestions).set({ planId: row.id, acceptedAt: new Date() }).where(eq(physioPlanSuggestions.id, sg.id));
    return row;
  });
}

async function latestExamCautionMissing(ex: any, patientId: number, deviceIds: number[], protocolId: number | null): Promise<{ text: string } | null> {
  const [e] = await ex.select({ assessment: medicalExams.assessment }).from(medicalExams)
    .where(and(eq(medicalExams.patientId, patientId), eq(medicalExams.caseType, "physiotherapy"),
      sql`NOT EXISTS (SELECT 1 FROM medical_exam_cancellations c WHERE c.exam_id = ${medicalExams.id})`))
    .orderBy(desc(medicalExams.signedAt), desc(medicalExams.id)).limit(1);
  if (!e) return null;
  const a = readStoredAssessment(e.assessment);
  const codes = deviceIds.length ? (await ex.select({ code: devices.code }).from(devices).where(inArray(devices.id, deviceIds))).map((r: any) => String(r.code)) : [];
  const [pr] = protocolId ? await ex.select({ code: physioProtocols.code }).from(physioProtocols).where(eq(physioProtocols.id, protocolId)) : [];
  const keys = examCautionInputsMissing(a, { deviceCodes: codes, protocolCode: pr?.code ?? null });
  const { examCautionText } = await import("./suggest");
  return keys.length ? { text: examCautionText(keys, (a as any)?.core?.group) } : null;
}
/** احتياطاتُ آخر معاينةٍ حيّة الإلزامية (`examPrecautions`) — ما لا جهازَ له، أو ما بقي جهازُه في الخطّة. */
export async function latestExamPrecautions(ex: any, patientId: number, deviceCodes: string[]): Promise<{ key: string; ar: string; en: string }[]> {
  const [e] = await ex.select({ assessment: medicalExams.assessment }).from(medicalExams)
    .where(and(eq(medicalExams.patientId, patientId), eq(medicalExams.caseType, "physiotherapy"),
      sql`NOT EXISTS (SELECT 1 FROM medical_exam_cancellations c WHERE c.exam_id = ${medicalExams.id})`))
    .orderBy(desc(medicalExams.signedAt), desc(medicalExams.id)).limit(1);
  if (!e) return [];
  return examPrecautions(readStoredAssessment(e.assessment)).filter((x) => x.deviceCode === null || deviceCodes.includes(x.deviceCode));
}
async function latestExamGroupUnconfirmed(ex: any, patientId: number): Promise<boolean> {
  const [e] = await ex.select({ assessment: medicalExams.assessment }).from(medicalExams)
    .where(and(eq(medicalExams.patientId, patientId), eq(medicalExams.caseType, "physiotherapy"),
      sql`NOT EXISTS (SELECT 1 FROM medical_exam_cancellations c WHERE c.exam_id = ${medicalExams.id})`))
    .orderBy(desc(medicalExams.signedAt), desc(medicalExams.id)).limit(1);
  return Boolean(e) && !examGroupConfirmed(readStoredAssessment(e.assessment));
}

/** معرّفاتُ الأجهزة التي تمنعها آخرُ معاينة علاجٍ طبيعيّ غيرِ ملغاة للمريض (`BC-PT-02` وحدها — القديمةُ لا موانعَ حتميةً فيها). */
async function examForbiddenDeviceIds(ex: any, patientId: number): Promise<Set<number>> {
  const [e] = await ex.select({ assessment: medicalExams.assessment }).from(medicalExams)
    .where(and(eq(medicalExams.patientId, patientId), eq(medicalExams.caseType, "physiotherapy"),
      sql`NOT EXISTS (SELECT 1 FROM medical_exam_cancellations c WHERE c.exam_id = ${medicalExams.id})`))
    .orderBy(desc(medicalExams.signedAt), desc(medicalExams.id)).limit(1);
  if (!e) return new Set();
  const codes = forbiddenDevices(readStoredAssessment(e.assessment), { today: baghdadTodayYmd() }).map((f) => f.deviceCode);
  if (!codes.length) return new Set();
  const rows = await ex.select({ id: devices.id }).from(devices).where(inArray(devices.code, codes));
  return new Set(rows.map((x: any) => Number(x.id)));
}

async function lockPlan(tx: any, id: number): Promise<PhysioPlan> {
  const [row] = await tx.select().from(physioPlans).where(eq(physioPlans.id, id)).for("update");
  if (!row) throw new PlanError(404, PLAN_NOT_FOUND);
  return row;
}

// ══ §4.hi — خطّةٌ يدويةٌ موازية لخطّة Bionic AI نافذة (ترحيل ٢٠٩) ═════════════════════════════════════
/** **خطّةُ Bionic AI المعتمَدة النافذة للمريض** (غيرُ هذه الخطّة) — الأحدثُ إن كانت أكثر. */
export async function activeOpusPlanOf(ex: any, patientId: number, excludePlanId: number): Promise<{ id: number; titleAr: string } | null> {
  const r = ((await ex.execute(sql`SELECT id, title_ar FROM physio_plans WHERE patient_id = ${patientId} AND origin = 'opus' AND status = 'approved'
      AND id <> ${excludePlanId} ORDER BY id DESC LIMIT 1`)) as any).rows?.[0];
  return r ? { id: Number(r.id), titleAr: String(r.title_ar ?? "") } : null;
}
/**
 * **هل تقف هذه الخطّةُ اليدوية؟** — للمريض خطّةُ Bionic AI معتمَدة، ولا سماحَ مكتوبٌ على هذه (`parallel_permit_at`). وخطّةُ Bionic AI نفسُها لا تقف هنا.
 * ⟵ خطّةُ Bionic AI النافذة (للرسالة) أو `null`.
 */
export async function parallelBlockOf(ex: any, plan: { id: number; patientId: number; origin: string | null; parallelPermitAt?: Date | string | null }):
  Promise<{ id: number; titleAr: string } | null> {
  if (plan.origin === "opus" || plan.parallelPermitAt) return null;
  return activeOpusPlanOf(ex, plan.patientId, plan.id);
}
/**
 * **قفلُ المريض قبل «بدء العلاج» و«اعتماد» خطّةٍ يدوية** — القفلُ الاستشاريّ نفسُه الذي يأخذه اعتمادُ خطّة Bionic AI قبل صفّ خطّتها (`lockPlanForOpus`)،
 * فلا يلتقي الاعتمادان في لحظةٍ واحدة: الثاني ينتظر الأوّل ثمّ يرى خطّتَه معتمَدة (هذا يُردّ `parallel_opus_plan_active`، وذاك `patient_has_active_plan`).
 * الترتيبُ: المريضُ ⟵ صفُّ الخطّة، كترتيب §4.hc.
 */
async function lockPatientOfPlanTx(tx: any, id: number): Promise<void> {
  const p0 = ((await tx.execute(sql`SELECT patient_id FROM physio_plans WHERE id = ${id}`)) as any).rows?.[0];
  if (p0) await (await import("../physio_agent/store")).lockPatientAgent(tx, Number(p0.patient_id));
}
/** يرفض «بدء العلاج» و«اعتماد» والتنفيذ بلا سماح — ٤٠٩ `parallel_opus_plan_active` برقم خطّة Bionic AI. */
export async function assertNotParallelTx(ex: any, plan: Parameters<typeof parallelBlockOf>[1]): Promise<void> {
  const opus = await parallelBlockOf(ex, plan);
  if (opus) throw new PlanError(409, parallelBlockedText(opus.titleAr), PARALLEL_OPUS_CODE, { opusPlanId: opus.id });
}
/**
 * **«اسمح بخطّةٍ يدويةٍ موازية»** — المعتمِدُ وحده (الحارسُ في الباب)، بسببٍ مكتوب، على خطّةٍ يدويةٍ غير منتهية والمريضُ له خطّةُ Bionic AI معتمَدة.
 * يُكتب على الخطّة (يراه كلُّ قارئ) ويُنبَّه كاتبُها؛ وسطرُ التدقيق في الباب.
 */
export async function permitParallelPlan(id: number, reason: string, actor: Actor) {
  return db.transaction(async (tx) => {
    const before = await lockPlan(tx, id);
    if (before.origin === "opus") throw new PlanError(400, `السماحُ لخطّةٍ يدوية بجانب خطّة ${AI_BRAND} — لا لخطّة ${AI_BRAND} نفسِها`, "parallel_not_manual");
    if (!isPlanEditable(before.status)) throw new PlanError(409, "الخطّةُ منتهية");
    if (before.parallelPermitAt) throw new PlanError(409, "سُمح بهذه الخطّة من قبل", "parallel_already_permitted");
    const opus = await activeOpusPlanOf(tx, before.patientId, before.id);
    if (!opus) throw new PlanError(409, `لا خطّةَ ${AI_BRAND} معتمَدة لهذا المريض — لا حاجةَ للسماح`, "no_parallel_opus");
    const now = new Date();
    const [after] = await tx.update(physioPlans).set({ parallelPermitAt: now, parallelPermitBy: actor.userId, parallelPermitByName: actor.name,
      parallelPermitReason: reason, parallelPermitOpusPlanId: opus.id, updatedAt: now }).where(eq(physioPlans.id, id)).returning();
    if (after.createdBy) {
      await enqueueStaffEvent(tx, {
        event: "physio_plan_decided", targetUserIds: [after.createdBy], excludeUserId: actor.userId,
        text: `✅ سُمح بخطّتك اليدوية بجانب خطّة ${AI_BRAND}: ${await patientLabel(tx, after.patientId, after.branchId)}\n${after.titleAr}\nالسبب: ${reason}\n— ${actor.name ?? ""}`,
        linkPath: `/physio/plans/${id}`,
      });
    }
    return { before, after, opus };
  });
}

/** حالةُ بروتوكول الخطّة الآن — `null` لخطّةٍ بلا بروتوكول. */
async function protocolStatusOf(ex: any, protocolId: number | null): Promise<string | null> {
  if (!protocolId) return null;
  const [r] = await ex.select({ status: physioProtocols.status }).from(physioProtocols).where(eq(physioProtocols.id, protocolId));
  return r?.status ?? null;
}

/** **مشرفٌ يعمل في خطّة غيره** — فيُنبَّه كاتبُها (§4.cz). */
const supervisorActsOnOthers = (plan: PhysioPlan, actor: Actor): boolean =>
  Boolean(actor.isApprover) && plan.createdBy != null && plan.createdBy !== actor.userId;
/** **أخصائيٌّ يحذف خطّةَ زميله أو يغيّر نوعَها** (§4.eh) — فيُنبَّه كاتبُها كما يُنبَّه بفعل المشرف. */
const colleagueActsOnOthers = (plan: PhysioPlan, actor: Actor): boolean =>
  !actor.isApprover && plan.createdBy != null && plan.createdBy !== actor.userId;

/** **تنبيهُ كاتب الخطّة بما فعله المشرف** — موافقةً وتعديلاً وإيقافاً واستبدالاً وحذفاً (§4.cz). */
async function notifyAuthor(tx: any, plan: PhysioPlan, actor: Actor, line: string, linkPath = `/physio/plans/${plan.id}`) {
  if (!plan.createdBy) return;
  await enqueueStaffEvent(tx, {
    event: "physio_plan_decided", targetUserIds: [plan.createdBy], excludeUserId: actor.userId,
    text: `${line}: ${await patientLabel(tx, plan.patientId, plan.branchId)}\n${plan.titleAr}${actor.name ? ` — ${actor.name}` : ""}`,
    linkPath,
  });
}

/** مراجعةُ المشرف مكتوبةً على الصفّ: نظر فيها مَن ومتى. */
const reviewedBy = (actor: Actor) => ({ reviewStatus: "reviewed", reviewedBy: actor.userId, reviewedByName: actor.name, reviewedAt: new Date() });
/** والعكس: عدّلها غيرُ المشرف وهي تُنفَّذ ⟵ تنتظر نظرَه (§4.do). */
const AWAITING_REVIEW = { reviewStatus: "awaiting", reviewedBy: null, reviewedByName: null, reviewedAt: null } as const;

type NextStatus = (current: PlanStatus, protocolStatus: string | null) => PlanStatus;

/**
 * **حالةُ الخطّة بعد أيّ تعديل** — نصوصاً وأجهزةً ومراحلَ وتمارينَ ومقاييس، قاعدةٌ واحدة: **المعتمَدةُ تبقى تُنفَّذ بيد أيّ كاتب** (§4.do —
 * «لا تحتاج اعتمادَ سليم»)؛ بيد المشرف في خطّة غيره ⟵ «راجعها المشرف» ويُنبَّه كاتبُها، وبيد الأخصائيّ ⟵ «بانتظار مراجعة المشرف» ويُنبَّه
 * المشرف باسم مَن عدّل. والتنبيهاتُ بعد كتابة التوابع (`notifyPlanEdit`) فتقول ما تختلف به الخطّةُ بعد التعديل.
 */
async function applyPlanEdit(tx: any, before: PhysioPlan, fields: Record<string, unknown>, nextStatus: NextStatus, actor: Actor) {
  const status = nextStatus(before.status as PlanStatus, await protocolStatusOf(tx, before.protocolId));
  const keptActive = before.status === "approved" && status === "approved";
  const bySupervisor = keptActive && supervisorActsOnOthers(before, actor);
  const backToReview = keptActive && !actor.isApprover;
  const [after] = await tx.update(physioPlans).set({
    ...fields, status, updatedBy: actor.userId, updatedByName: actor.name, updatedAt: new Date(),
    ...(bySupervisor ? reviewedBy(actor) : {}),
    ...(backToReview ? AWAITING_REVIEW : {}),
  }).where(eq(physioPlans.id, before.id)).returning();
  //  `demoted` باقٍ في الردّ لشاشاتٍ أقدم — لا تعود خطّةٌ إلى الاعتماد بتعديلٍ بعد اليوم (§4.do).
  return { after: after as PhysioPlan, demoted: false, backToReview, bySupervisor };
}

async function notifyPlanEdit(tx: any, r: { after: PhysioPlan; backToReview: boolean; bySupervisor: boolean }, actor: Actor) {
  if (r.backToReview) {
    await notifyPending(tx, r.after, actor, "عُدّلت خطّةٌ تُنفَّذ — للاطّلاع والمراجعة", "✏️",
      [`عدّلها ${actor.name ?? "—"}`, await diffLineOf(tx, r.after)]);
  }
  if (r.bySupervisor) await notifyAuthor(tx, r.after, actor, "✏️ عدّل المشرفُ خطّتك");
}

export async function updatePlan(id: number, input: PlanInput, nextStatus: NextStatus, actor: Actor) {
  return db.transaction(async (tx) => {
    const before = await lockPlan(tx, id);
    if (!isPlanEditable(before.status)) throw new PlanError(409, "الخطّةُ منتهية — لا تُعدَّل");
    const avail = await availableDeviceIds(tx, before.branchId);
    const had = new Set((await tx.select({ d: physioPlanDevices.deviceId }).from(physioPlanDevices)
      .where(eq(physioPlanDevices.planId, id))).map((r) => Number(r.d)));
    const bad = input.devices.find((d) => !avail.has(d.deviceId) && !had.has(d.deviceId));
    if (bad) throw new PlanError(400, "جهازٌ غيرُ متوفّرٍ في فرع الخطّة");
    const { devices: lines, ...fields } = input;
    const r = await applyPlanEdit(tx, before, fields, nextStatus, actor);
    await tx.delete(physioPlanDevices).where(eq(physioPlanDevices.planId, id));
    if (lines.length) {
      await tx.insert(physioPlanDevices).values(lines.map((l, i) => planDeviceRow(id, l, i)));
    }
    await notifyPlanEdit(tx, r, actor);
    return { before, after: r.after, demoted: r.demoted, backToReview: r.backToReview };
  });
}

/**
 * **تعديلُ مراحل الخطّة وتمارينها لهذا المريض** (ترحيل ١٢٣، §4.dd — قرارُ المالك: «مرونةُ سليم نفسُها لكلّ أخصائيّ… لما اختير للمريض
 * دون تأثّر الرئيسي») — التمارينُ والتكراراتُ والمجموعاتُ والثباتُ والراحةُ والجرعةُ ونطاقُ الجلسات والنصوص. البروتوكولُ لا يُمَسّ،
 * وحالةُ الخطّة بقاعدة كلّ تعديل (`applyPlanEdit`).
 */
export async function setPlanPhases(id: number, phases: PhaseInput[], nextStatus: NextStatus, actor: Actor) {
  return db.transaction(async (tx) => {
    const before = await lockPlan(tx, id);
    if (!isPlanEditable(before.status)) throw new PlanError(409, "الخطّةُ منتهية — لا تُعدَّل");
    const oldPhases = await getPlanPhases(id, tx);
    await writePlanPhases(tx, id, phases);
    const r = await applyPlanEdit(tx, before, {}, nextStatus, actor);
    await notifyPlanEdit(tx, r, actor);
    return {
      before: { status: before.status, phases: oldPhases.map(({ exercises, ...ph }: any) => ({ ...ph, exercises: exercises.map(({ exercise, ...x }: any) => x) })) },
      after: r.after, demoted: r.demoted, backToReview: r.backToReview,
    };
  });
}

async function notifyPending(tx: any, plan: PhysioPlan, actor: Actor, prefix = "خطّة علاج طبيعي تنتظر الاعتماد", icon = "📋", extra: (string | null)[] = [],
  linkPath = `/physio/plans/${plan.id}`) {
  const who = await patientLabel(tx, plan.patientId, plan.branchId);
  await enqueueStaffEvent(tx, {
    event: "physio_plan_pending", excludeUserId: actor.userId,
    text: [`${icon} ${prefix}: ${who}`, `${plan.titleAr}${plan.createdByName ? ` — كتبها ${plan.createdByName}` : ""}`, ...extra]
      .filter(Boolean).join("\n"),
    linkPath,
  });
}

/** سطرُ الفروق في التنبيه — «تختلف عن البروتوكول في …» أو «مطابقةٌ…»؛ وخطّةٌ بلا بروتوكول ⟵ «بلا بروتوكول». */
async function diffLineOf(ex: any, plan: PhysioPlan): Promise<string> {
  if (!plan.protocolId) return "خطّةٌ بلا بروتوكول";
  const d = await planDiffFor(plan, ex);
  return d ? diffSummaryLine(d.diff) : "خطّةٌ بلا بروتوكول";
}

/**
 * **«بدء العلاج»** (§4.cz، و§4.do) — كاتبُ الخطّة يبدؤها بنفسه من المسوّدة أو المُعادة أو المنتظِرة، **على أيّ بروتوكولٍ أو بلا بروتوكول**
 * (قرارُ المالك ٢٠٢٦-١٠-١١: «لا تحتاج اعتمادَ سليم ليبدأ، وإنّما اطّلاعَه»). فتصير معتمَدةً تُنفَّذ في الحال، و«بانتظار مراجعة المشرف»؛
 * ويُنبَّه المشرفُ والمسؤول باسم المريض وكاتبها وما تختلف به عن البروتوكول، والمنفّذون المسنَدون. وإن بدأها مشرفٌ فهي مراجَعةٌ أصلاً.
 */
export async function activatePlan(id: number, actor: Actor) {
  return db.transaction(async (tx) => {
    await lockPatientOfPlanTx(tx, id);
    const before = await lockPlan(tx, id);
    if (!canSelfActivate(before.status)) throw new PlanError(409, ALREADY_STARTED);
    //  §4.hi — لا تبدأ يدويةٌ بجانب خطّة Bionic AI نافذة بلا سماحٍ مكتوب.
    await assertNotParallelTx(tx, before);
    const now = new Date();
    const [after] = await tx.update(physioPlans).set({
      status: "approved", submittedAt: now, decidedBy: actor.userId, decidedByName: actor.name, decidedAt: now, returnNote: null,
      ...(actor.isApprover ? reviewedBy(actor) : AWAITING_REVIEW),
      updatedBy: actor.userId, updatedByName: actor.name, updatedAt: now,
    }).where(eq(physioPlans.id, id)).returning();
    if (!actor.isApprover) {
      await notifyPending(tx, after, actor, "خطّةٌ جديدة بدأت — للاطّلاع والمراجعة", "🆕", [await diffLineOf(tx, after)]);
    }
    const ids = (await tx.select({ u: physioPlanAssignees.userId }).from(physioPlanAssignees)
      .where(eq(physioPlanAssignees.planId, id))).map((r) => Number(r.u));
    await notifyAssigned(tx, after, ids, actor);
    return { before, after };
  });
}

/** **«موافقة المشرف»** (§4.cz) — على خطّةٍ بدأها كاتبُها وتنتظر المراجعة؛ ويُنبَّه الكاتب. */
export async function reviewPlan(id: number, actor: Actor) {
  return db.transaction(async (tx) => {
    const before = await lockPlan(tx, id);
    if (!canReviewFrom(before.status, before.reviewStatus)) throw new PlanError(409, "لا مراجعةَ معلَّقة على هذه الخطّة");
    const [after] = await tx.update(physioPlans).set({ ...reviewedBy(actor), updatedAt: new Date() })
      .where(eq(physioPlans.id, id)).returning();
    await notifyAuthor(tx, after, actor, "✅ وافق المشرفُ على خطّتك");
    return { before, after };
  });
}

/** **إرسالٌ للاعتماد** — من المسوّدة أو المُعادة، ويصل التنبيهُ المسؤولَ والمشرفَ العام. */
export async function submitPlan(id: number, actor: Actor) {
  return db.transaction(async (tx) => {
    const before = await lockPlan(tx, id);
    if (!canSubmitFrom(before.status)) throw new PlanError(409, "أُرسلت الخطّةُ للاعتماد من قبل أو قُرِّرت");
    const [after] = await tx.update(physioPlans).set({ status: "pending", submittedAt: new Date(), updatedAt: new Date(),
      updatedBy: actor.userId, updatedByName: actor.name }).where(eq(physioPlans.id, id)).returning();
    await notifyPending(tx, after, actor);
    return after;
  });
}

/** **اعتمادٌ أو إعادة** — والكاتبُ يُنبَّه، والمنفّذون عند الاعتماد. */
export async function decidePlan(id: number, decision: "approve" | "return", note: string | null, actor: Actor) {
  return db.transaction(async (tx) => {
    if (decision === "approve") await lockPatientOfPlanTx(tx, id);
    const before = await lockPlan(tx, id);
    if (decision === "approve" ? !canApproveFrom(before.status) : !canReturnFrom(before.status)) {
      throw new PlanError(409, decision === "approve" ? "الخطّةُ معتمَدةٌ أو موقوفة" : "تُعاد الخطّةُ المنتظِرةُ للاعتماد وحدها");
    }
    //  §4.hi — ولا تُعتمد بجانبها: المعتمِدُ يسمح أوّلاً بسببٍ مكتوب («اسمح بخطّةٍ موازية»)، فيبقى السببُ على الخطّة.
    if (decision === "approve") await assertNotParallelTx(tx, before);
    const [after] = await tx.update(physioPlans).set({
      status: decision === "approve" ? "approved" : "returned",
      decidedBy: actor.userId, decidedByName: actor.name, decidedAt: new Date(),
      returnNote: decision === "return" ? note : null, updatedAt: new Date(),
      //  اعتمادُ المشرف قبل البدء مراجعةٌ بنفسه (§4.cz).
      ...(decision === "approve" ? reviewedBy(actor) : {}),
    }).where(eq(physioPlans.id, id)).returning();
    const who = await patientLabel(tx, after.patientId, after.branchId);
    if (after.createdBy) {
      await enqueueStaffEvent(tx, {
        event: "physio_plan_decided", targetUserIds: [after.createdBy], excludeUserId: actor.userId,
        text: decision === "approve"
          ? `✅ اعتُمدت خطّتك: ${who}\n${after.titleAr} — ${actor.name ?? ""}`
          : `↩️ أُعيدت خطّتك بملاحظة: ${who}\n${after.titleAr}\nالملاحظة: ${note ?? ""}`,
        linkPath: `/physio/plans/${id}`,
      });
    }
    if (decision === "approve") {
      const ids = (await tx.select({ u: physioPlanAssignees.userId }).from(physioPlanAssignees)
        .where(eq(physioPlanAssignees.planId, id))).map((r) => Number(r.u));
      await notifyAssigned(tx, after, ids, actor, who);
    }
    return { before, after };
  });
}

async function notifyAssigned(tx: any, plan: PhysioPlan, userIds: number[], actor: Actor, who?: string) {
  if (!userIds.length) return;
  await enqueueStaffEvent(tx, {
    event: "physio_plan_assigned", targetUserIds: userIds, excludeUserId: actor.userId,
    text: `🧑‍⚕️ أُسندت إليك خطّة علاج طبيعي معتمَدة: ${who ?? await patientLabel(tx, plan.patientId, plan.branchId)}\n${plan.titleAr}`,
    linkPath: `/physio/plans/${plan.id}`,
  });
}

/** **الإيقاف** — لا محو: الخطّةُ تبقى تاريخاً بسببها. */
export async function stopPlan(id: number, reason: string, actor: Actor) {
  return db.transaction(async (tx) => {
    //  §4.hb D13 — خطّةُ Opus: قفلُ المريض أوّلاً، ووظيفةُ «تعديل» عليها تُلغى واقتراحُها يقدُم.
    await lockOpusPatientFirstTx(tx, id);
    const before = await lockPlan(tx, id);
    if (before.origin === "opus") await onOpusPlanClosingTx(tx, id, "plan_closed", actor);
    if (before.status === "stopped") throw new PlanError(409, "الخطّةُ موقوفة من قبل");
    if (before.status === "graduated") throw new PlanError(409, "الخطّةُ منتهيةٌ بتخرّج المريض");
    const [after] = await tx.update(physioPlans).set({ status: "stopped", stopReason: reason, stoppedAt: new Date(),
      updatedBy: actor.userId, updatedByName: actor.name, updatedAt: new Date() }).where(eq(physioPlans.id, id)).returning();
    if (supervisorActsOnOthers(before, actor)) await notifyAuthor(tx, after, actor, `⛔ أوقف المشرفُ خطّتك (${reason})`);
    return { before, after };
  });
}

/** مَن يُسنَد إليه في فرعٍ: أدوارُ القسم النشطة التي تعمل فيه. */
export async function assigneeCandidates(branchId: number) {
  const rows = await db.select({
    id: systemUsers.id, name: systemUsers.displayName, role: systemUsers.role, extraRoles: systemUsers.extraRoles,
    branchId: systemUsers.branchId, branchIds: systemUsers.branchIds, isActive: systemUsers.isActive,
  }).from(systemUsers);
  return rows.filter((u) => u.isActive !== false && isPlanAssigneeRole(u) && worksIn(u, branchId))
    .map((u) => ({ id: u.id, name: u.name, role: u.role }))
    .sort((a, b) => String(a.name).localeCompare(String(b.name), "ar"));
}

function worksIn(u: { branchId: number | null; branchIds: unknown }, branchId: number): boolean {
  const list = Array.isArray(u.branchIds) ? (u.branchIds as unknown[]).map(Number) : [];
  return u.branchId === branchId || list.includes(branchId);
}

/** **الإسناد** — يُستبدل كاملاً. والجددُ يُنبَّهون إن كانت الخطّةُ معتمَدة. */
export async function setAssignees(id: number, userIds: number[], actor: Actor) {
  return db.transaction(async (tx) => {
    const plan = await lockPlan(tx, id);
    if (!isPlanEditable(plan.status)) throw new PlanError(409, "الخطّةُ منتهية — موقوفةٌ أو متخرّجة");
    const allowed = new Set((await assigneeCandidates(plan.branchId)).map((u) => u.id));
    if (userIds.some((u) => !allowed.has(u))) throw new PlanError(400, "يُسنَد إلى أدوار العلاج الطبيعي العاملة في فرع الخطّة وحدها");
    const before = (await tx.select({ u: physioPlanAssignees.userId }).from(physioPlanAssignees)
      .where(eq(physioPlanAssignees.planId, id))).map((r) => Number(r.u));
    await tx.delete(physioPlanAssignees).where(eq(physioPlanAssignees.planId, id));
    if (userIds.length) {
      await tx.insert(physioPlanAssignees).values(userIds.map((u) => ({ planId: id, userId: u, assignedBy: actor.userId })));
    }
    if (plan.status === "approved") await notifyAssigned(tx, plan, userIds.filter((u) => !before.includes(u)), actor);
    return { before, after: userIds };
  });
}

/** **حذفُ الخطّة** (طلبُ المالك ٢٠٢٦-١٠-٠٧) — لكاتبها: الأخصائيّ والمشرف العام والمسؤول (§4.eh)، وبأيّ حالة. أجهزتُها ومنفّذوها يتبعونها،
 *  والصورةُ الكاملة تُعاد لسطر التدقيق فلا يضيع ما حُذف. وحذفُ الأخصائيّ خطّةً بدأ علاجُها يصل المشرفَ للاطّلاع. */
export async function deletePlan(id: number, actor: Actor) {
  return db.transaction(async (tx) => {
    await lockOpusPatientFirstTx(tx, id);
    const plan = await lockPlan(tx, id);
    //  §4.hj — **ورقةٌ مطبوعة تشير إلى نسخة** (نقطةُ المرحلة ٨ في §4.hb): الورقةُ في يد المعالج أو في الملفّ — فالخطّةُ لا تُحذف (تُوقَف).
    if (plan.origin === "opus" && await (await import("./sheets")).hasPrintedSheetTx(tx, id)) {
      throw new PlanError(409, "طُبعت من هذه الخطّة ورقةٌ تشير إلى نسختها — لا تُحذف؛ أوقفها بدل حذفها", "plan_sheet_printed");
    }
    //  §4.hb — نسخُ خطّة Opus في صورة سطر التدقيق، ووظيفتُها تُلغى واقتراحُها يقدُم (والنسخُ تتبع الخطّةَ بـ`ON DELETE CASCADE`).
    const opusVersions = plan.origin === "opus" ? (await tx.execute(sql`SELECT version, how, reason, snapshot_hash, created_by_name, created_at FROM physio_plan_versions
        WHERE plan_id = ${id} ORDER BY version`) as any).rows : [];
    //  §4.hc — إسنادُ الأجزاء وبدائلُ هذه الخطّة في صورة سطر التدقيق (يتبعونها بـ`ON DELETE CASCADE`).
    const partAssignments = plan.origin === "opus" ? (await tx.execute(sql`SELECT part, user_id, assigned_by_name, assigned_at FROM physio_plan_part_assignments WHERE plan_id = ${id}`) as any).rows : [];
    if (plan.origin === "opus") await onOpusPlanClosingTx(tx, id, "plan_deleted", actor);
    const substitutions = plan.origin === "opus" ? (await tx.execute(sql`SELECT id, assignee_id, substitute_id, part, date_from, date_to, status, lapse_reason FROM physio_plan_substitutions
        WHERE plan_id = ${id}`) as any).rows : [];
    const lines = await tx.select().from(physioPlanDevices).where(eq(physioPlanDevices.planId, id));
    const assignees = (await tx.select({ u: physioPlanAssignees.userId }).from(physioPlanAssignees)
      .where(eq(physioPlanAssignees.planId, id))).map((r) => Number(r.u));
    //  مراحلُها وتمارينُها تتبعها (`ON DELETE CASCADE`) — وصورتُها في سطر التدقيق.
    const phases = (await getPlanPhases(id, tx)).map(({ exercises, ...ph }: any) => ({ ...ph, exercises: exercises.map(({ exercise, ...x }: any) => x) }));
    await tx.delete(physioPlans).where(eq(physioPlans.id, id));
    //  الخطّةُ لم تعد — فالرابطُ ملفُّ المريض (§4.cz).
    const patientPath = `/patients/${plan.patientId}`;
    if (supervisorActsOnOthers(plan, actor)) await notifyAuthor(tx, plan, actor, "🗑️ حذف المشرفُ خطّتك", patientPath);
    if (colleagueActsOnOthers(plan, actor)) await notifyAuthor(tx, plan, actor, "🗑️ حذف زميلٌ خطّتك", patientPath);
    //  §4.eh — خطّةٌ تُنفَّذ حذفها غيرُ المشرف: يعلم المشرفُ والمسؤول (والحارسان في المسار: لا جلساتَ ولا تقييمات).
    if (plan.status === "approved" && !actor.isApprover) {
      await notifyPending(tx, plan, actor, "حُذفت خطّةٌ بدأ علاجُها — للاطّلاع", "🗑️", [`حذفها ${actor.name ?? "—"}`], patientPath);
    }
    return { ...plan, devices: lines, assignees, phases, ...(plan.origin === "opus" ? { opusVersions, partAssignments, substitutions } : {}) };
  });
}

/**
 * **تغييرُ نوع الخطّة** (طلبُ المالك ٢٠٢٦-١٠-٠٧) — لكاتبها: الأخصائيّ والمشرف العام والمسؤول (§4.eh): الخطّةُ نفسُها تمتلئ من بروتوكولٍ آخر
 * (العنوانُ والأهدافُ والتمارينُ والموانعُ والجرعةُ والأجهزة) — لا تعديلُ مواصفاتها. ويبقى المريضُ والفرعُ والمنفّذون
 * و«ملاحظات الأخصائيّ لهذا المريض» والحالة؛ والمنفّذون يُنبَّهون إن كانت معتمَدة. **وبيد الأخصائيّ في خطّةٍ تُنفَّذ** تبقى تُنفَّذ
 * و«بانتظار مراجعة المشرف» ويُنبَّه المشرفُ بالنوعين — قاعدةُ كلّ تعديلٍ بيده (§4.do).
 */
export async function changePlanProtocol(id: number, protocolId: number, actor: Actor) {
  return db.transaction(async (tx) => {
    const before = await lockPlan(tx, id);
    if (!isPlanEditable(before.status)) throw new PlanError(409, "الخطّةُ منتهية — لا يتغيّر نوعُها");
    if (before.protocolId === protocolId) throw new PlanError(409, "هذا هو نوعُ الخطّة الحاليّ");
    const { base, lines } = await protocolFill(tx, protocolId, before.branchId);
    const [after] = await tx.update(physioPlans).set({ ...base, updatedBy: actor.userId, updatedByName: actor.name, updatedAt: new Date(),
      //  استبدالُ المشرف نوعَ خطّةٍ تُنفَّذ قرارُه — فهي مراجَعة (§4.cz)؛ وبيد الأخصائيّ تنتظر مراجعتَه (§4.eh).
      ...(before.status === "approved" ? (actor.isApprover ? reviewedBy(actor) : AWAITING_REVIEW) : {}) })
      .where(eq(physioPlans.id, id)).returning();
    await tx.delete(physioPlanDevices).where(eq(physioPlanDevices.planId, id));
    //  كخطّةٍ جديدة (§4.dd): الأساسيُّ وحده، والمساعدُ يؤشّره الأخصائيّ؛ ومراحلُ البروتوكول الجديد بدلَ القديمة.
    const core = lines.filter((l: PlanDeviceInput) => l.centreUse === "core");
    if (core.length) {
      await tx.insert(physioPlanDevices).values(core.map((l: PlanDeviceInput, i: number) => planDeviceRow(id, l, i)));
    }
    await tx.delete(physioPlanPhases).where(eq(physioPlanPhases.planId, id));
    await copyProtocolPhases(tx, protocolId, id);
    //  §4.do — مقاييسُ الخطّة تتبع البروتوكولَ الجديد (`measuresOwn` = false في `protocolFill`).
    await tx.delete(physioPlanMeasures).where(eq(physioPlanMeasures.planId, id));
    if (after.status === "approved") {
      const ids = (await tx.select({ u: physioPlanAssignees.userId }).from(physioPlanAssignees)
        .where(eq(physioPlanAssignees.planId, id))).map((r) => Number(r.u));
      if (ids.length) {
        await enqueueStaffEvent(tx, {
          event: "physio_plan_assigned", targetUserIds: ids, excludeUserId: actor.userId,
          text: `🔄 تغيّر نوعُ خطّةٍ مسندة إليك: ${await patientLabel(tx, after.patientId, after.branchId)}\n${before.titleAr} ⟵ ${after.titleAr}`,
          linkPath: `/physio/plans/${id}`,
        });
      }
    }
    if (after.status === "approved" && !actor.isApprover) {
      await notifyPending(tx, after, actor, "تغيّر نوعُ خطّةٍ تُنفَّذ — للاطّلاع والمراجعة", "🔄",
        [`غيّرها ${actor.name ?? "—"}`, `${before.titleAr} ⟵ ${after.titleAr}`]);
    }
    if (supervisorActsOnOthers(before, actor)) await notifyAuthor(tx, after, actor, `🔄 استبدل المشرفُ نوعَ خطّتك (كانت «${before.titleAr}»)`);
    if (colleagueActsOnOthers(before, actor)) await notifyAuthor(tx, after, actor, `🔄 غيّر زميلٌ نوعَ خطّتك (كانت «${before.titleAr}»)`);
    return { before, after };
  });
}
