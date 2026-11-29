// **إعادةُ التقييم** (ترحيل ١١٣، §4.cp — المرحلةُ السادسة) — طبقةُ البيانات. القواعدُ في `shared/physio_assessments.ts`.
//
// التقييمُ في معاملةٍ واحدة بقفل الخطّة: القياساتُ لقطةٌ بتعريف مقاييس البروتوكول يومَها، والقرارُ «تخرّج» يجعل الخطّةَ `graduated`
// و«إيقاف» يجعلها `stopped` بسببه — في المعاملة نفسِها. و«مستحقّ التقييم» يُحسب من آخر تقييمٍ ويوم الاعتماد ومدّة الخطّة (`assessmentDue`).
import { closeOpusForbidden } from "@shared/physio_plan_assignment";
import { lockOpusPatientFirstTx, onOpusPlanClosingTx } from "../physio_agent/versions";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "../db";
import { enqueueStaffEvent } from "../staff_telegram/outbox";
import { branches, patients, physioAssessments, physioPlanSessions, physioPlans, physioProtocols, type PhysioPlan } from "@shared/schema";
import {
  assessmentDue, parseAssessment, planGoalsList, type AssessmentKind, type MeasureDef, type ScoreSnap,
} from "@shared/physio_assessments";
import { isPlanClosed } from "@shared/physio_plans";
import { effectiveMeasures, PlanError, protocolMeasureDefs, type Actor } from "./store";

/** يومُ بغداد لطابعٍ زمنيّ. */
export const baghdadDayOf = (d: Date | string | null | undefined): string | null =>
  d ? new Date(new Date(d).getTime() + 3 * 3600 * 1000).toISOString().slice(0, 10) : null;

/** مقاييسُ بروتوكولٍ بأرقامها. وخطّةٌ بلا بروتوكول ⟵ لا مقاييسَ إلّا الألمَ والأهداف — ومقاييسُ الخطّة نفسِها في `effectiveMeasures` (§4.do). */
export async function protocolMeasures(protocolId: number | null, ex: any = db): Promise<MeasureDef[]> {
  return protocolMeasureDefs(protocolId, ex);
}

export async function planAssessments(planId: number) {
  return db.select().from(physioAssessments).where(eq(physioAssessments.planId, planId))
    .orderBy(asc(physioAssessments.assessedOn), asc(physioAssessments.id));
}

/** الجلساتُ المنفّذة (غيرُ الملغاة) ويومُ آخرها — لموعد الختاميّ بعدد الجلسات (ترحيل ١٢٣، §4.dd). */
export async function executedSessions(planId: number): Promise<{ executed: number; lastSessionOn: string | null }> {
  const [r] = await db.select({ n: sql<number>`count(*)::int`, last: sql<string | null>`max(${physioPlanSessions.sessionDate})::text` })
    .from(physioPlanSessions).where(and(eq(physioPlanSessions.planId, planId), isNull(physioPlanSessions.cancelledAt)));
  return { executed: Number(r?.n ?? 0), lastSessionOn: r?.last ?? null };
}

/**
 * ما تعرضه صفحةُ الخطّة: التقييماتُ، **ومقاييسُ الخطّة** (لها إن عُدّلت لمريضها — §4.do — وإلّا مقاييسُ بروتوكولها الآن وحالُ اعتمادها)،
 * وأهدافُها سطوراً، والموعدُ التالي. ومقاييسُ الخطّة نفسِها لا حالَ اعتمادٍ لها (`own`): كتبها كاتبُ الخطّة لمريضه.
 */
export async function planAssessmentView(plan: PhysioPlan, today: string) {
  const list = await planAssessments(plan.id);
  const ses = await executedSessions(plan.id);
  const measures = await effectiveMeasures(plan);
  const [pr] = plan.protocolId && !plan.measuresOwn
    ? await db.select({ s: physioProtocols.measuresStatus }).from(physioProtocols).where(eq(physioProtocols.id, plan.protocolId))
    : [];
  const last = list[list.length - 1];
  return {
    assessments: list, measures, measuresStatus: plan.measuresOwn ? "own" : pr?.s ?? null, goals: planGoalsList(plan.goals),
    due: assessmentDue({ status: plan.status, approvedOn: baghdadDayOf(plan.decidedAt), durationWeeks: plan.durationWeeks,
      lastOn: last ? String(last.assessedOn) : null, count: list.length, today,
      totalSessions: plan.totalSessions, sessionsPerWeek: plan.sessionsPerWeek, ...ses }),
    sessions: { ...ses, total: plan.totalSessions },
  };
}

/**
 * **تقييمٌ جديد** — كاتبُ خطط على خطّةٍ غيرِ منتهية. النوعُ من التاريخ والقرار: الأوّلُ «أوّليّ»، و«تخرّج»/«إيقاف» «ختاميّ»، وما سواهما «دوريّ».
 */
export async function recordAssessment(planId: number, body: unknown, actor: Actor, opts: { canClose?: boolean } = {}) {
  return db.transaction(async (tx) => {
    //  §4.hb D13 — خطّةُ Opus: قفلُ المريض أوّلاً (التخرّجُ والإيقافُ يُغلقانها).
    await lockOpusPatientFirstTx(tx, planId);
    const [plan] = await tx.select().from(physioPlans).where(eq(physioPlans.id, planId)).for("update");
    if (!plan) throw new PlanError(404, "الخطّة غير موجودة");
    if (isPlanClosed(plan.status)) throw new PlanError(409, "الخطّةُ منتهية — موقوفةٌ أو متخرّجة");
    const measures = await effectiveMeasures(plan, tx);
    const input = parseAssessment(body, measures, plan.status);
    if (typeof input === "string") throw new PlanError(400, input);
    //  §4.hc — **قرارُ المالك D** تحت القفل أيضاً: «تخرّج» و«إيقاف» خطّة Bionic AI للأخصائيّ والمسؤول والمشرف العام وحدهم (`canCloseOpusPlans`).
    if ((input.decision === "discharge" || input.decision === "stop") && plan.origin === "opus" && opts.canClose !== true) {
      throw new PlanError(403, closeOpusForbidden(), "close_forbidden");
    }
    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(physioAssessments).where(eq(physioAssessments.planId, planId));
    const kind: AssessmentKind = input.decision === "discharge" || input.decision === "stop" ? "final" : Number(n) === 0 ? "baseline" : "periodic";
    const byCode = new Map(measures.map((m) => [m.code, m]));
    const scores: ScoreSnap[] = input.scores.map((s) => ({ ...byCode.get(s.code)!, value: s.value }));
    const [row] = await tx.insert(physioAssessments).values({
      planId, patientId: plan.patientId, branchId: plan.branchId, kind, assessedOn: input.assessedOn, pain: input.pain,
      scores, goals: input.goals, notes: input.notes, decision: input.decision,
      assessedBy: actor.userId, assessedByName: actor.name,
    }).returning();
    let after: PhysioPlan = plan;
    if ((input.decision === "discharge" || input.decision === "stop") && plan.origin === "opus") await onOpusPlanClosingTx(tx, planId, "plan_closed", actor);
    if (input.decision === "discharge") {
      [after] = await tx.update(physioPlans).set({ status: "graduated", graduatedAt: new Date(), graduatedBy: actor.userId, graduatedByName: actor.name,
        updatedBy: actor.userId, updatedByName: actor.name, updatedAt: new Date() }).where(eq(physioPlans.id, planId)).returning();
    } else if (input.decision === "stop") {
      [after] = await tx.update(physioPlans).set({ status: "stopped", stopReason: input.notes, stoppedAt: new Date(),
        updatedBy: actor.userId, updatedByName: actor.name, updatedAt: new Date() }).where(eq(physioPlans.id, planId)).returning();
    }
    //  §4.hb — **«تعديل» على خطّة Opus لا يفتحه المعالج** (يعدّلها المعتمِدان وحدهما): يُنبَّه المعتمِدون بقراره فلا يضيع.
    if (input.decision === "modify" && plan.origin === "opus" && plan.status === "approved") {
      const pt = ((await tx.execute(sql`SELECT p.name, p.patient_code, b.name AS branch FROM patients p LEFT JOIN branches b ON b.id = ${plan.branchId}
          WHERE p.id = ${plan.patientId}`)) as any).rows[0];
      await enqueueStaffEvent(tx, { event: "physio_opus_plan_ready", excludeUserId: actor.userId,
        text: `📝 قرّر ${actor.name ?? "المعالج"} في تقييمٍ أنّ خطّة Bionic AI تحتاج تعديلاً — يعدّلها المعتمِد${input.notes ? ` (${input.notes.slice(0, 200)})` : ""}: ${pt?.name ?? `#${plan.patientId}`}${pt?.patient_code ? ` (${pt.patient_code})` : ""}${pt?.branch ? ` — ${pt.branch}` : ""}`,
        linkPath: `/physio/plans/${planId}` });
    }
    return { row, before: plan, after };
  });
}

/**
 * **مستحقّ التقييم** — الخططُ المعتمَدة في الفروع المعطاة (أو التي كتبها `createdBy` وحده) التي حلّ موعدُ تقييمها أو لم يُجرَ أوّليُّها،
 * الأكثرُ تأخّراً أوّلاً.
 */
export async function dueList(p: { branchIds: number[] | null; createdBy: number | null; today: string }) {
  const conds: any[] = [eq(physioPlans.status, "approved"), isNull(patients.deletedAt)];
  if (p.branchIds) conds.push(p.branchIds.length ? inArray(physioPlans.branchId, p.branchIds) : sql`false`);
  if (p.createdBy) conds.push(eq(physioPlans.createdBy, p.createdBy));
  const rows = await db.select({
    planId: physioPlans.id, titleAr: physioPlans.titleAr, titleEn: physioPlans.titleEn, branchId: physioPlans.branchId, branchName: branches.name,
    patientId: patients.id, patientName: patients.name, patientCode: patients.patientCode,
    createdBy: physioPlans.createdBy, createdByName: physioPlans.createdByName, decidedAt: physioPlans.decidedAt, durationWeeks: physioPlans.durationWeeks,
    totalSessions: physioPlans.totalSessions, sessionsPerWeek: physioPlans.sessionsPerWeek,
    executed: sql<number>`(SELECT count(*)::int FROM physio_plan_sessions s WHERE s.plan_id = "physio_plans"."id" AND s.cancelled_at IS NULL)`,
    lastSessionOn: sql<string | null>`(SELECT max(s.session_date)::text FROM physio_plan_sessions s WHERE s.plan_id = "physio_plans"."id" AND s.cancelled_at IS NULL)`,
    lastOn: sql<string | null>`(SELECT max(a.assessed_on)::text FROM physio_assessments a WHERE a.plan_id = "physio_plans"."id")`,
    count: sql<number>`(SELECT count(*)::int FROM physio_assessments a WHERE a.plan_id = "physio_plans"."id")`,
  }).from(physioPlans)
    .innerJoin(patients, eq(patients.id, physioPlans.patientId))
    .leftJoin(branches, eq(branches.id, physioPlans.branchId))
    .where(and(...conds)).orderBy(desc(physioPlans.id)).limit(1000);
  return rows
    .map((r) => ({ ...r, due: assessmentDue({ status: "approved", approvedOn: baghdadDayOf(r.decidedAt), durationWeeks: r.durationWeeks,
      lastOn: r.lastOn, count: Number(r.count), today: p.today,
      totalSessions: r.totalSessions, sessionsPerWeek: r.sessionsPerWeek, executed: Number(r.executed), lastSessionOn: r.lastSessionOn }) }))
    .filter((r) => r.due.state === "baseline" || r.due.state === "due")
    .sort((a, b) => b.due.overdueDays - a.due.overdueDays);
}

export async function planHasAssessments(planId: number): Promise<boolean> {
  const [r] = await db.select({ id: physioAssessments.id }).from(physioAssessments).where(eq(physioAssessments.planId, planId)).limit(1);
  return Boolean(r);
}
