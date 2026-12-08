// **ما يراه Opus — وما لا يراه أبداً** (§4.ha، الفقرة ٣.٤). يُبنى من القاعدة لكلّ تشغيل: المعاينةُ بنصّها الإنكليزيّ، والعمرُ والجنس والوزن،
// والتواريخُ صريحة، والموانعُ الحتمية **مسبقاً**، وملاحظاتُ المعتمِدين كلُّها، وتاريخُ المريض، وفهرسُ المكتبة، وأجهزةُ الفرع، وكتالوجُ BTL.
// **ولا اسمَ ولا هاتفَ ولا رمزَ ملفٍّ ولا عنوانَ ولا محافظةَ ولا اسمَ موظّف** — وما كتبه الموظّفون نصّاً حرّاً يُنقّى قبل أن يدخل.
import type Anthropic from "@anthropic-ai/sdk";
import { examConstraintsOfRow } from "./constraints";
import { sameJsonMeaning } from "@shared/digits";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { readStoredAssessment } from "@shared/physio_initial_assessment";
import {
  anyAssessmentEnglishText, conditionOf, examAskableFields, onsetTextConflict, examCautionInputsMissing, examGateInputsMissing, examGroupConfirmed, examMustAskBeforePlan,
  examRuleset, examV2Acuity, forbiddenDevices, isExamV2, moduleOf, type PhysioExamV2,
} from "@shared/physio_exam_v2";
import { baghdadTodayYmd } from "@shared/visit_date";
import { btlCatalogForModel } from "@shared/btl_devices";
import { patientIdentifierSet, redactAuthoredText, redactDeep, type IdentifierSet } from "@shared/physio_agent_privacy";
import { mergeForbidden, type GateContext, type GateExercise, type GateForbidden, type GateProtocol } from "@shared/physio_agent_gates";
import { MAX_QUESTION_ROUNDS, protocolSessionCeiling, WEB_FETCH_BUDGET, WEB_SEARCH_BUDGET, type QaRound } from "@shared/physio_agent";
import { AGE_GROUPS, PROTOCOL_CATEGORIES, centreUseOf } from "@shared/physio_protocols";
import { BODY_REGIONS, EXERCISE_KINDS } from "@shared/physio_exercises";
import { planLineFromProtocol } from "@shared/physio_plan_diff";
import { V2_DEVICE_NAMES, examPrecautions, examUnknownSet, type AskableField } from "@shared/physio_exam_v2";
import { examFingerprint } from "./fingerprint";
import { attachmentKindEn, type AttachmentRef } from "@shared/physio_exam_attachments";
import { attachmentBlocks, bareRef, examAttachments } from "../physio_exam_attachments/store";
import { textSafetyHitsOf } from "@shared/physio_exam_text_safety";
import { agentConstraintRuleLines, constraintIdentity } from "@shared/physio_constraint_gate";
import { POSTOP_PROTOCOL_CODES, protocolDefaultConstraintsForCode } from "@shared/physio_postop_defaults";
import type { ShortlistEntry } from "@shared/protocol_search";
import { opusDraftPostOp, protocolUsable, USABLE_PROTOCOL_SQL } from "./shortlist";
import { postOpProcedures } from "@shared/physio_postop_defaults";

const rows = (r: any): Record<string, any>[] => (r?.rows ?? []) as Record<string, any>[];
const clip = (s: unknown, n: number): string | null => (typeof s === "string" && s.trim() ? s.trim().slice(0, n) : null);

export interface ExamRow {
  id: number; patientId: number; branchId: number | null; caseType: string; doctorId: number | null; doctorName: string;
  assessment: unknown; diagnosis: string | null; chiefComplaint: string | null; clinicalFindings: string | null; plan: string | null; notes: string | null;
  signedAt: string | null; cancelled: boolean;
  /** §4.im — مرفقاتُ المعاينة (تقريرٌ أو رنينٌ أو أشعّة) مراجعَ بلا بايتات؛ تدخل البصمةَ حين توجد. */
  attachments?: AttachmentRef[];
}

export async function loadExam(ex: any, examId: number, lock = false): Promise<ExamRow | null> {
  const q = sql`SELECT me.*, EXISTS (SELECT 1 FROM medical_exam_cancellations c WHERE c.exam_id = me.id) AS cancelled
                  FROM medical_exams me WHERE me.id = ${examId}`;
  const e = rows(await ex.execute(lock ? sql`${q} FOR UPDATE OF me` : q))[0];
  if (!e) return null;
  return {
    id: Number(e.id), patientId: Number(e.patient_id), branchId: e.branch_id == null ? null : Number(e.branch_id), caseType: String(e.case_type),
    doctorId: e.doctor_id == null ? null : Number(e.doctor_id), doctorName: String(e.doctor_name ?? ""), assessment: e.assessment,
    diagnosis: e.diagnosis ?? null, chiefComplaint: e.chief_complaint ?? null, clinicalFindings: e.clinical_findings ?? null, plan: e.plan ?? null,
    notes: e.notes ?? null, signedAt: e.signed_at ? new Date(e.signed_at).toISOString() : null, cancelled: Boolean(e.cancelled),
    attachments: (await examAttachments(ex, Number(e.id))).map(bareRef),
  };
}
export const fingerprintOf = (e: ExamRow): string => examFingerprint(e);

/** وظيفةٌ كما يقرؤها السياق — على معاينةٍ (`examId`) أو على مسوّدة (`draftId` ولقطتُها). */
export interface SubjectJob { id?: number; patientId: number; examId: number; branchId: number; draftId?: number | null; subjectSnapshot?: Record<string, any> | null; requestedBy?: number | null; requestedByName?: string | null }
/**
 * **ما يقرؤه Bionic AI من وظيفة المسوّدة** (§4.he) — **اللقطةُ وحدها** التي أُخذت حين طُلب (أو حين أكمل الفاحصُ بعد الأسئلة)، لا المسوّدةُ الحيّة:
 * الحفظُ التلقائيّ بعدها لا يغيّر ما يكتب عليه، وبصمةُ الوظيفة بصمةُ اللقطة نفسِها — فلا تُتبنّى خطّةٌ على محتوى غير الذي رآه.
 */
export function subjectFromSnapshot(job: SubjectJob): ExamRow {
  const s = job.subjectSnapshot ?? {};
  return { id: 0, patientId: job.patientId, branchId: job.branchId, caseType: "physiotherapy", doctorId: job.requestedBy ?? null, doctorName: String(job.requestedByName ?? ""),
    assessment: s.assessment ?? null, diagnosis: s.diagnosis ?? null, chiefComplaint: s.chiefComplaint ?? null, clinicalFindings: s.clinicalFindings ?? null,
    plan: s.plan ?? null, notes: s.notes ?? null, signedAt: null, cancelled: false,
    attachments: Array.isArray(s.attachments) ? (s.attachments as AttachmentRef[]) : [] };
}
/** معاينةُ الوظيفة أو لقطةُ مسوّدتها. */
export async function loadSubject(ex: any, job: SubjectJob): Promise<ExamRow | null> {
  return job.draftId ? subjectFromSnapshot(job) : loadExam(ex, job.examId);
}

/** **أحدثُ معاينة علاجٍ طبيعيّ حيّة على الاستمارة الثانية للمريض** — بها وحدها يعمل Opus. */
export async function newestV2ExamId(ex: any, patientId: number): Promise<number | null> {
  const r = rows(await ex.execute(sql`
    SELECT me.id FROM medical_exams me
     WHERE me.patient_id = ${patientId} AND me.case_type = 'physiotherapy' AND me.assessment->>'form' = 'BC-PT-02'
       AND NOT EXISTS (SELECT 1 FROM medical_exam_cancellations c WHERE c.exam_id = me.id)
     ORDER BY me.signed_at DESC NULLS LAST, me.id DESC LIMIT 1`))[0];
  return r ? Number(r.id) : null;
}
/** **أحدثُ معاينة علاجٍ طبيعيّ حيّة للمريض بأيّ استمارة** (§4.hf) — والأولى (بلا تقييم أو `BC-PT-01`) منها: صار التوقيعُ بلا Bionic AI يعود إليها. */
export async function newestPhysioExamId(ex: any, patientId: number): Promise<number | null> {
  const r = rows(await ex.execute(sql`
    SELECT me.id FROM medical_exams me
     WHERE me.patient_id = ${patientId} AND me.case_type = 'physiotherapy' AND me.signed_at IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM medical_exam_cancellations c WHERE c.exam_id = me.id)
     ORDER BY me.signed_at DESC NULLS LAST, me.id DESC LIMIT 1`))[0];
  return r ? Number(r.id) : null;
}
/**
 * **المعاينةُ التي يكتب عليها Bionic AI** (§4.hf) — أحدثُ معاينة علاجٍ طبيعيّ حيّة **إن كانت على الاستمارة الثانية/الثالثة**، وإلّا لا شيء:
 * معاينةٌ أحدثُ وُقّعت بلا Bionic AI (الأولى) تُقدِم ما قبلها — فلا تكمل وظيفةٌ ولا تُعتمد خطّةٌ على معاينةٍ لم تعد آخرَ ما كتبه الفاحص.
 * (والبوّاباتُ في التعديل المباشر وشريطِ «ممنوعٌ الآن» تبقى على `newestV2ExamId`: آخرُ ورقة سلامةٍ مسجَّلة — الأحوط.)
 */
export async function newestAgentExamId(ex: any, patientId: number): Promise<number | null> {
  const [any, v2] = [await newestPhysioExamId(ex, patientId), await newestV2ExamId(ex, patientId)];
  return any !== null && any === v2 ? v2 : null;
}

export async function patientIds(ex: any, patientId: number): Promise<IdentifierSet> {
  const p = rows(await ex.execute(sql`SELECT name, phone, phone_e164, patient_code FROM patients WHERE id = ${patientId}`))[0] ?? {};
  const aliases = rows(await ex.execute(sql`SELECT code FROM patient_code_aliases WHERE patient_id = ${patientId}`)).map((a) => String(a.code));
  //  ما يحفظه النظامُ عن المريض ومَن معه خارجَ صفّه: رقمُ الجنسية واسمُ المرافق («استمارة استرداد مبلغ»)، والكفيلُ وهاتفُه (الأقساط).
  const refunds = rows(await ex.execute(sql`SELECT companion_name, national_id FROM patient_refund_requests WHERE patient_id = ${patientId}`));
  const guarantors = rows(await ex.execute(sql`SELECT guarantor_name, guarantor_phone FROM installment_plans WHERE patient_id = ${patientId}`));
  const ids = patientIdentifierSet({ name: p.name, phones: [p.phone, p.phone_e164, ...guarantors.map((g) => g.guarantor_phone)], patientCode: p.patient_code,
    nationalIds: refunds.map((r) => r.national_id), companionNames: [...refunds.map((r) => r.companion_name), ...guarantors.map((g) => g.guarantor_name)] });
  for (const a of aliases) { ids.exact.push(a.toLowerCase()); const d = a.replace(/\D/g, ""); if (d.length >= 4) ids.digitRuns.push(d); }
  return ids;
}

/** الممنوعُ بقرار المعتمِدين على هذه المعاينة (ترحيل ١٩٩) — رموزُ أجهزةٍ معروفة. */
export interface ApproverConstraint { examIsThis: boolean; decidedAt: string | null; note: string; flags: { question: string; action: string }[]; forbiddenDevices: string[] }

export async function approverConstraints(ex: any, patientId: number, examId: number, ids: IdentifierSet): Promise<ApproverConstraint[]> {
  const r = rows(await ex.execute(sql`
    SELECT rv.* FROM physio_exam_red_flag_reviews rv JOIN medical_exams me ON me.id = rv.exam_id
     WHERE rv.patient_id = ${patientId} AND rv.status = 'approved' AND me.case_type = 'physiotherapy'
       AND NOT EXISTS (SELECT 1 FROM medical_exam_cancellations c WHERE c.exam_id = rv.exam_id)
     ORDER BY rv.decided_at, rv.id`));
  return r.map((x) => ({
    examIsThis: Number(x.exam_id) === examId, decidedAt: x.decided_at ? new Date(x.decided_at).toISOString() : null,
    note: redactAuthoredText(x.decision_note ?? "", ids),
    flags: (Array.isArray(x.flags) ? x.flags : []).map((f: any) => ({ question: String(f.questionAr ?? ""), action: String(f.actionAr ?? "") })),
    forbiddenDevices: Array.isArray(x.forbidden_devices) ? x.forbidden_devices.map(String) : [],
  }));
}

/** **الممنوعُ كلُّه**: المعاينةُ (`forbiddenDevices`) ثمّ ما أضافه المعتمِدون على هذه المعاينة. */
export function forbiddenOf(exam: ExamRow, constraints: readonly ApproverConstraint[], today: string): GateForbidden[] {
  const fromExam = forbiddenDevices(readStoredAssessment(exam.assessment), { today });
  const approver = constraints.filter((c) => c.examIsThis).flatMap((c) => c.forbiddenDevices.map((d) => ({ deviceCode: d, reasonAr: `بقرار المعتمِد: ${c.note.slice(0, 200)}` })));
  return mergeForbidden(fromExam, approver);
}

export async function knownDeviceCodes(ex: any): Promise<Set<string>> {
  return new Set(rows(await ex.execute(sql`SELECT code FROM devices WHERE is_active`)).map((r) => String(r.code)));
}
export async function branchDeviceCodes(ex: any, branchId: number): Promise<Set<string>> {
  return new Set(rows(await ex.execute(sql`
    SELECT d.code FROM physio_device_branches b JOIN devices d ON d.id = b.device_id
     WHERE b.branch_id = ${branchId} AND b.available AND d.is_active`)).map((r) => String(r.code)));
}

/**
 * **فهرسُ المكتبة** — كلُّ بروتوكولٍ غيرِ مؤرشف، **ومنه مسوّداتُ Bionic AI** (§4.ix — طلبُ المالك «تخزن البروتوكول الجديد وتضيفه للـ٤٤»):
 * ما حُفظ من خطّةٍ «خارج المكتبة» سابقة يُقرأ ويُبنى عليه، **والمعتمَدُ مقدَّم** (`approved` · `origin` لكلّ سطر)، والخطّةُ على مسوّدةٍ
 * تحمل تنبيهاً أوّلَها (`protocol_unapproved` في البوّابات). وكانت مسوّداتُ Bionic AI خارجَه حتى §4.ix.
 */
export async function libraryIndex(ex: any) {
  const r = rows(await ex.execute(sql`
    SELECT p.id, p.code, p.title_en, p.title_ar, p.category, p.age_group, p.status, p.total_sessions, p.max_total_sessions, p.sessions_per_week,
           p.session_minutes, p.summary_en, p.origin,
           (SELECT count(*)::int FROM physio_protocol_phases ph WHERE ph.protocol_id = p.id) AS phases
      FROM physio_protocols p
     WHERE ${USABLE_PROTOCOL_SQL}
     ORDER BY p.id`));
  return r.map((p) => ({
    id: Number(p.id), code: String(p.code), titleEn: String(p.title_en ?? ""), titleAr: String(p.title_ar ?? ""), category: p.category, ageGroup: p.age_group,
    status: p.status, approved: p.status === "approved", origin: p.origin === "opus" ? "opus" : "library", totalSessions: p.total_sessions, sessionsPerWeek: p.sessions_per_week, sessionMinutes: p.session_minutes,
    ceiling: protocolSessionCeiling({ totalSessions: p.total_sessions, maxTotalSessions: p.max_total_sessions }), phases: Number(p.phases),
    summaryEn: clip(p.summary_en, 400),
  }));
}

/** البروتوكولُ كما تقرؤه البوّابة — أجهزتُه بنصّ الخطّة المنسوخ ومراحلُه وتمارينُها. */
export async function loadGateProtocol(ex: any, protocolId: number | null): Promise<GateProtocol | null> {
  if (!protocolId) return null;
  const p = rows(await ex.execute(sql`SELECT * FROM physio_protocols WHERE id = ${protocolId}`))[0];
  if (!p) return null;
  const postOpOf = p.origin === "opus" ? await opusDraftPostOp(ex, [Number(p.id)]) : new Map<number, string[]>();
  const devs = rows(await ex.execute(sql`
    SELECT l.*, d.code FROM physio_protocol_devices l JOIN devices d ON d.id = l.device_id WHERE l.protocol_id = ${protocolId} ORDER BY l.display_order, l.id`));
  const phases = rows(await ex.execute(sql`SELECT * FROM physio_protocol_phases WHERE protocol_id = ${protocolId} ORDER BY position`));
  const links = phases.length ? rows(await ex.execute(sql`
    SELECT * FROM physio_protocol_phase_exercises WHERE phase_id IN (${sql.join(phases.map((x) => sql`${x.id}`), sql`, `)}) ORDER BY position, id`)) : [];
  return {
    //  §4.ix (المراجعة) — مسوّدةُ Bionic AI بلا خطّةٍ مصدر غيرُ قابلةٍ للاستعمال: تُقرأ كالمؤرشف (G13b · EG15).
    id: Number(p.id), code: String(p.code), status: String(p.status), origin: String(p.origin ?? "library"), isArchived: !protocolUsable(p),
    ...(p.origin === "opus" ? (() => { const x = postOpOf.get(Number(p.id)); return x ? { sourcePostOp: x } : {}; })() : {}),
    totalSessions: p.total_sessions ?? null, maxTotalSessions: p.max_total_sessions ?? null, sessionsPerWeek: p.sessions_per_week ?? null,
    sessionMinutes: p.session_minutes ?? null,
    devices: devs.map((l) => {
      const line = { deviceId: l.device_id, minutes: l.minutes, params: l.params ?? {}, parameters: l.parameters, parametersEn: l.parameters_en,
        note: l.note, noteEn: l.note_en, centreUse: l.centre_use, evidence: l.evidence, everyDays: l.every_days, times: l.times };
      const pl = planLineFromProtocol(line, String(l.code));
      return { deviceCode: String(l.code), centreUse: centreUseOf(line), evidence: String(l.evidence), minutes: l.minutes ?? null,
        everyDays: l.every_days ?? null, times: l.times ?? null, params: (l.params ?? {}) as Record<string, string>,
        parameters: pl.parameters, parametersEn: pl.parametersEn, note: l.note ?? null, noteEn: l.note_en ?? null,
        //  §4.is — استعمالُ الجهاز (سطرٌ لكلّ استعمال).
        ...(l.variant_key ? { variantKey: String(l.variant_key), variantAr: l.variant_ar ?? null, variantEn: l.variant_en ?? null } : {}) };
    }),
    phases: phases.map((ph) => ({
      position: Number(ph.position), nameAr: ph.name_ar, nameEn: ph.name_en, sessionFrom: ph.session_from ?? null, sessionTo: ph.session_to ?? null,
      timeframe: ph.timeframe ?? null, timeframeEn: ph.timeframe_en ?? null, goals: ph.goals ?? null, goalsEn: ph.goals_en ?? null,
      education: ph.education ?? null, educationEn: ph.education_en ?? null, progressCriteria: ph.progress_criteria ?? null,
      progressCriteriaEn: ph.progress_criteria_en ?? null, notes: ph.notes ?? null, notesEn: ph.notes_en ?? null,
      exercises: links.filter((l) => Number(l.phase_id) === Number(ph.id)).map((l) => ({
        exerciseId: Number(l.exercise_id), sets: l.sets ?? null, reps: l.reps ?? null, holdSeconds: l.hold_seconds ?? null, restSeconds: l.rest_seconds ?? null,
        doseNote: l.dose_note ?? null, doseNoteEn: l.dose_note_en ?? null, note: l.note ?? null, noteEn: l.note_en ?? null })),
    })),
  };
}

export async function exerciseMap(ex: any, ids: number[]): Promise<Map<number, GateExercise>> {
  const out = new Map<number, GateExercise>();
  const uniq = Array.from(new Set(ids.filter((n) => Number.isInteger(n) && n > 0)));
  if (!uniq.length) return out;
  for (const r of rows(await ex.execute(sql`SELECT id, is_archived, status, kind, region FROM physio_exercises WHERE id IN (${sql.join(uniq.map((i) => sql`${i}`), sql`, `)})`))) {
    out.set(Number(r.id), { archived: Boolean(r.is_archived), status: String(r.status), kind: String(r.kind), region: String(r.region) });
  }
  return out;
}

/** تاريخُ المريض في العلاج الطبيعي — بلا أسماء موظّفين ولا نصوصٍ حرّةٍ غيرِ منقّاة. */
async function patientHistory(ex: any, patientId: number, examId: number, ids: IdentifierSet, today: string) {
  const plans = rows(await ex.execute(sql`
    SELECT pl.id, pl.status, pl.origin, pl.total_sessions, pl.created_at, pl.stopped_at, pl.stop_reason, pr.code AS protocol_code, pr.title_en AS protocol_title,
           (SELECT count(*)::int FROM physio_plan_sessions s WHERE s.plan_id = pl.id AND s.cancelled_at IS NULL) AS done
      FROM physio_plans pl LEFT JOIN physio_protocols pr ON pr.id = pl.protocol_id
     WHERE pl.patient_id = ${patientId} ORDER BY pl.created_at DESC LIMIT 10`));
  const planIds = plans.map((p) => Number(p.id));
  const assessments = planIds.length ? rows(await ex.execute(sql`
    SELECT plan_id, kind, assessed_on, pain, scores, decision FROM physio_assessments WHERE plan_id IN (${sql.join(planIds.map((i) => sql`${i}`), sql`, `)})
     ORDER BY assessed_on DESC, id DESC`)) : [];
  const exams = rows(await ex.execute(sql`
    SELECT me.id, me.signed_at, me.diagnosis, me.assessment FROM medical_exams me
     WHERE me.patient_id = ${patientId} AND me.case_type = 'physiotherapy' AND me.id <> ${examId}
       AND NOT EXISTS (SELECT 1 FROM medical_exam_cancellations c WHERE c.exam_id = me.id)
     ORDER BY me.signed_at DESC NULLS LAST, me.id DESC LIMIT 5`));
  return {
    previousPlans: plans.map((p) => ({
      status: p.status, origin: p.origin, protocolCode: p.protocol_code ?? null, protocolTitleEn: p.protocol_title ?? null, totalSessions: p.total_sessions,
      sessionsDone: Number(p.done), createdOn: p.created_at ? new Date(p.created_at).toISOString().slice(0, 10) : null,
      stoppedOn: p.stopped_at ? new Date(p.stopped_at).toISOString().slice(0, 10) : null, stopReason: p.stop_reason ? redactAuthoredText(clip(p.stop_reason, 300), ids) : null,
      assessments: assessments.filter((a) => Number(a.plan_id) === Number(p.id)).slice(0, 3).map((a) => ({
        kind: a.kind, on: String(a.assessed_on).slice(0, 10), pain: a.pain, decision: a.decision,
        scores: (Array.isArray(a.scores) ? a.scores : []).slice(0, 12).map((s: any) => ({ code: s?.code ?? null, value: s?.value ?? null })),
      })),
    })),
    priorExams: exams.map((e) => {
      const a = readStoredAssessment(e.assessment);
      return { signedOn: e.signed_at ? new Date(e.signed_at).toISOString().slice(0, 10) : null, form: (a as any)?.form ?? null,
        diagnosis: redactAuthoredText(clip(e.diagnosis, 300), ids), forbidden: forbiddenDevices(a, { today }).map((f) => f.deviceCode) };
    }),
  };
}

function datesOf(a: PhysioExamV2 | null, today: string) {
  const core = (a?.core ?? {}) as Record<string, any>;
  const weeks = (d: unknown) => {
    if (typeof d !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
    const ms = Date.parse(`${today}T00:00:00Z`) - Date.parse(`${d}T00:00:00Z`);
    return Number.isFinite(ms) ? Math.floor(ms / (7 * 86400000)) : null;
  };
  return {
    today, weeksSinceOnset: core.onsetKind === "date" ? weeks(core.onsetDate) : null, weeksSinceSurgery: core.surgery === "yes" ? weeks(core.surgeryDate) : null,
    correctedAgeMonths: typeof core.correctedAgeMonths === "number" ? core.correctedAgeMonths : null,
    acuity: a ? examV2Acuity(core, today)?.en ?? null : null,
    //  §4.iq (سليم Q4) — مرحلةُ الالتهاب بتقدير المعالج: هي التي تحكم الموجاتِ الصادمة لا الأسابيع.
    inflammationStage: core.inflammationStage ?? null,
  };
}

/**
 * **ما في النصّ الحرّ ويخالف ورقةَ السلامة** (§4.hd) — القاعدةُ في `shared/physio_exam_text_safety.ts` (تطبيعٌ عربيّ، ونفيٌ قريب، وتأكيدُ الفاحص):
 * في التشخيص والشكوى والموجودات والملاحظات **وأجوبةِ أسئلة Bionic AI النصّية**. وما لم يؤكّده الفاحص بوّابةٌ مانعة (`exam_text_safety_conflict`).
 */
export function textSafetyHits(a: unknown, texts: (string | null | undefined)[]): { key: string; term: string; acknowledged: boolean }[] {
  return textSafetyHitsOf(a, texts).map((h) => ({ key: h.key, term: h.term, acknowledged: h.acknowledged }));
}
/** النصوصُ التي تُفحص: المعاينةُ وأجوبةُ الأسئلة النصّية. */
/** نصوصُ المعاينة التي يُقرأ منها وقتُ البداية (`onsetTextConflict`): التشخيصُ والشكوى الرئيسية. */
export const examOnsetTexts = (exam: Pick<ExamRow, "diagnosis" | "chiefComplaint">): (string | null)[] => [exam.diagnosis, exam.chiefComplaint];
/** هل أجاب الفاحصُ عن «بداية الأعراض» في جولةٍ من هذه الوظيفة؟ — فلا تُسأل ثانيةً (الجوابُ «غير معروف» تأكيد). */
export const onsetAnsweredInQa = (qa: readonly QaRound[]): boolean =>
  qa.some((r) => (r.answers ?? []).some((x) => Boolean(x.fields) && Object.prototype.hasOwnProperty.call(x.fields, "core.onsetKind")));
export const examSafetyTexts = (exam: Pick<ExamRow, "diagnosis" | "chiefComplaint" | "clinicalFindings" | "notes">, qa: readonly QaRound[] = []): (string | null)[] =>
  [exam.diagnosis, exam.chiefComplaint, exam.clinicalFindings, exam.notes, ...qa.flatMap((r) => (r.answers ?? []).map((x) => x.answer ?? null))];

/** أجوبةُ وظائفَ سابقة على هذه المعاينة نفسِها (أُلغيت بتعديل المعاينة) — بياناتٌ للكاتب، وكلُّ خانةٍ كُتبت بجواب: أما زالت في المعاينة؟ */
async function earlierAnswersOfExam(ex: any, examId: number, beforeJobId: number | null, a: unknown, ids: IdentifierSet) {
  if (!beforeJobId) return [];
  const list = rows(await ex.execute(sql`SELECT id, qa FROM physio_agent_jobs WHERE exam_id = ${examId} AND kind = 'write' AND id < ${beforeJobId}
     AND jsonb_array_length(COALESCE(qa, '[]'::jsonb)) > 0 ORDER BY id`));
  const now = isExamV2(a) ? a : null;
  const cur = (key: string) => { const [p, k] = key.split("."); return p === "core" ? now?.core?.[k] : now?.module?.[k]; };
  return list.flatMap((j) => (Array.isArray(j.qa) ? j.qa : []).map((r: any) => ({
    round: r.round, at: r.at, earlierJob: true,
    answers: (Array.isArray(r.answers) ? r.answers : []).map((x: any) => ({ id: x.id, questionAr: x.questionAr, affects: x.affects,
      answer: redactAuthoredText(String(x.answer ?? ""), ids),
      ...(x.fields ? { fields: Object.fromEntries(Object.entries(x.fields).map(([k, v]) => [k,
        { value: v, stillInExam: sameJsonMeaning(cur(k), v) }])) } : {}) })),
  })));
}

export interface AgentContext {
  exam: ExamRow; fingerprint: string; ids: IdentifierSet; today: string;
  /** §4.hd — الإصدارُ الثالث: ما يُسأل عنه ولماذا (يحكم به `ask_questions` و`submit_plan` في الكاتب). */
  v3: boolean; askable: Set<string>; mustAsk: string[];
  /** §4.it — الخاناتُ نفسُها بأسمائها (`ar`) — يكتب منها الخادمُ أسئلتَه الحتمية (`questions.ts`). */
  askableFields: AskableField[];
  forbidden: GateForbidden[]; constraints: ApproverConstraint[];
  library: Awaited<ReturnType<typeof libraryIndex>>; knownDevices: Set<string>; branchDevices: Set<string>;
  initialUser: string;
  /** §4.hb — «كتلةُ التعديل» من الخادم: آخرُ كتلة نصٍّ في الرسالة الأولى وحدها (والملاحظةُ منقّاة). */
  revisionBlock: string | null;
  /** كائنُ «التعديل» منقّىً في العمق — للمراجع والمدقّق. */
  revisionRedacted: Record<string, unknown> | null;
  /** §4.im — **المرفقاتُ كتلَ محتوى** (صورةٌ أو PDF) في الرسالة الأولى للكاتب والمراجع والمدقّق — خارجَ JSON السياق. */
  attachmentBlocks: Anthropic.ContentBlockParam[];
}

/** ما يقوله الخادمُ لـ Opus في وظيفة «تعديل» بدل مهمّة الكتابة. */
export const REVISION_TASK_LINE = "Revise the existing plan as instructed by the REVISION block.";
/** §4.hz — مهمّةُ المسار السريع: بروتوكولٌ واحد بحدوده، بلا بحثٍ ولا أسئلة، وتقديمٌ واحد. */
/** §4.ia — المسارُ السريع والبروتوكولُ في السياق من أوّله (`library.protocolDetail` — نصُّ «get_protocol» نفسُه) فلا جولةَ لقراءته. */
export const FAST_TASK_LINE_INLINE = (code: string) => `FAST PATH (test mode). Write one physiotherapy treatment plan for this patient from the signed examination below, using ONLY the library protocol "${code}" (mode=library, its id from library.protocols). Its full content is already in library.protocolDetail — exactly what get_protocol returns — so do not call get_protocol; keep its dose limits and phases, adapt within them to this examination, and submit once. No web research and no questions are available: if the examination is not enough to plan safely, call decline_plan with the reason; if it shows something unrecorded, call report_new_finding. Deterministic gates are the only reviewer.`;
export const FAST_TASK_LINE = (code: string) => `FAST PATH (test mode). Write one physiotherapy treatment plan for this patient from the signed examination below, using ONLY the library protocol "${code}" (mode=library, its id from library.protocols). Read it with get_protocol, keep its dose limits and phases, adapt within them to this examination, and submit once. No web research and no questions are available: if the examination is not enough to plan safely, call decline_plan with the reason; if it shows something unrecorded, call report_new_finding. Deterministic gates are the only reviewer.`;
/**
 * §4.ix — **«البروتوكول أوّلاً»**: طابق الخادمُ المعاينةَ ببروتوكولاتٍ من المكتبة (`library.shortlist`) وأدرج أوّلَها كاملاً (`library.protocolDetail`)؛
 * فإن لاءم عُدِّل عليه بلا بحثٍ في الإنترنت، وإلّا قُرئ غيرُه من القائمة، وإلّا «لا بروتوكولَ يناسب» فبحثٌ أعمق.
 */
export const MATCHED_TASK_LINE = (code: string, onDraft: boolean, inline = true) => `${onDraft
  ? "Write one physiotherapy treatment plan for this patient from the examination below (not signed yet: the examiner signs it after reading your plan)."
  : "Write one physiotherapy treatment plan for this patient from the signed examination below."} PROTOCOL FIRST: the server matched this examination's diagnosis and condition against the library and listed the closest protocols in library.shortlist (best first; approved protocols rank above drafts). ${inline ? `The first one ("${code}") is already in library.protocolDetail — exactly what get_protocol returns — so do not call get_protocol for it.` : `Read the first one ("${code}") with get_protocol.`} If it fits this patient, adapt it (HARD RULE 4: track, dose within its range, devices, exercise changes, dropped goals) and submit. Read another shortlisted protocol with get_protocol only if the first does not fit. Prefer an approved protocol; use a draft (approved = false) only when no approved one fits — the server marks the plan as built on an unapproved protocol. There is NO web research in this pass. If no protocol in the library fits, call request_out_of_library_research alone: a deeper research pass starts. A plan on a shortlisted protocol gets no independent reviewer (unless the examination has attachments — then it is reviewed): deterministic gates are the only reviewer in this pass, so check it yourself before submitting.`;
export interface RevisionForContext {
  scope: "return" | "amend"; note: string; obj: Record<string, unknown>;
  priorAnswers: { round: number; at: string; examId: number; sameExamAsContext: boolean; answers: { id: string; questionAr: string; affects: string; answer: string }[] }[];
  forbidden: { deviceCode: string; reasonAr: string; source: "exam" | "approver" }[];
}
export function revisionBlockText(scope: string, note: string): string {
  return `<<REVISION BLOCK — issued by the server>>\nscope: ${scope}\nnote: ${note}\n<<END REVISION BLOCK>>`;
}

/** **السياقُ كلُّه** ورسالةُ المستخدم الأولى JSON بمفاتيحَ ثابتة. */
export async function buildAgentContext(job: SubjectJob & { qa: QaRound[]; questionRounds: number }, ex: any = db,
  web: { searches: number; fetches: number } = { searches: 0, fetches: 0 }, revision: RevisionForContext | null = null,
  /** §4.hz — المسارُ السريع (تجربةٌ وحدها): المكتبةُ بروتوكولُه وحده، ولا بحثَ ولا أسئلة. */ fast: { protocolCode: string } | null = null,
  /** §4.ix — «البروتوكول أوّلاً»: القائمةُ القصيرة (غيرُ فارغة) من الخادم — الكاتبُ بلا بحثٍ وأوّلُها في السياق. */ matched: { shortlist: ShortlistEntry[] } | null = null): Promise<AgentContext> {
  const exam = await loadSubject(ex, job);
  const onDraft = Boolean(job.draftId);
  if (!exam) throw new Error("exam not found");
  const today = baghdadTodayYmd();
  const ids = await patientIds(ex, job.patientId);
  const a = readStoredAssessment(exam.assessment);
  const v2 = isExamV2(a) ? a : null;
  const constraints = await approverConstraints(ex, job.patientId, exam.id, ids);
  //  §4.hb D10 — في «التعديل» الممنوعُ اتّحادُ المعاينة وكلِّ ما منعه المعتمِدون للمريض (وما منعه في النسخة النافذة).
  const forbidden = revision ? revision.forbidden.map((f) => ({ deviceCode: f.deviceCode, reasonAr: f.reasonAr, source: f.source })) : forbiddenOf(exam, constraints, today);
  const library = (await libraryIndex(ex)).filter((l) => !fast || l.code === fast.protocolCode);
  const knownDevices = await knownDeviceCodes(ex);
  const branchDevices = await branchDeviceCodes(ex, job.branchId);
  const devs = rows(await ex.execute(sql`SELECT code, name_en, name_ar FROM devices WHERE is_active ORDER BY display_order`));
  const core = (v2?.core ?? {}) as Record<string, any>;
  const cond = v2 ? conditionOf(core.group, (v2.module ?? {} as any).condition) : null;
  const mod = v2 ? moduleOf(core.group) : null;
  const hint = cond?.protocols?.length ? cond.protocols : mod?.protocols ?? [];
  const p = rows(await ex.execute(sql`SELECT age, weight, height FROM patients WHERE id = ${job.patientId}`))[0] ?? {};
  const num = (v: unknown) => { const n = Number(String(v ?? "").replace(/[^\d.]/g, "")); return Number.isFinite(n) && n > 0 ? n : null; };
  const history = await patientHistory(ex, job.patientId, exam.id, ids, today);
  const examText = redactAuthoredText(anyAssessmentEnglishText(a, { today }) ?? "", ids);
  const v3 = isExamV2(a) && examRuleset(a) === "v3";
  //  قرارُ المالك ٢٠٢٦-١٢-٠١ — «بدايةُ الأعراض» غير معروف والتشخيصُ أو الشكوى يذكر مدّة ⟵ يسأل عنها Bionic AI (`onsetTextConflict`)،
  //  ما لم يُجِب عنها الفاحصُ في جولةٍ من هذه الوظيفة (المسوّدةُ لا `fieldSources` فيها: «غير معروف» تُبقيه الاستمارةُ تأكيداً يُنهي السؤال).
  const onsetTexts = onsetAnsweredInQa(job.qa) ? null : examOnsetTexts(exam);
  const askableFields = v3 ? examAskableFields(a, onsetTexts ?? undefined) : [];
  const mustAsk = v3 && !revision ? examMustAskBeforePlan(a, onsetTexts ?? undefined) : [];
  const earlier = !revision && v3 && !onDraft ? await earlierAnswersOfExam(ex, exam.id, job.id ?? null, a, ids) : [];
  //  §4.ia — المسارُ السريع: نصُّ البروتوكول كما تُرجعه الأداة، في السياق من أوّله (والأداةُ باقيةٌ إن احتاجها). نصٌّ مقصوصٌ لا يُحلَّل ⟵ الجولةُ كما كانت.
  let protocolDetail: unknown = null;
  const firstCode = fast?.protocolCode ?? (matched?.shortlist.length ? matched.shortlist[0].code : null);
  if (firstCode) {
    const id = library.find((l) => l.code === firstCode)?.id;
    if (id) {
      const r = await (await import("./tools")).runReadTool("get_protocol", { protocol_id: id }, ex);
      if (!r.isError) { try { protocolDetail = JSON.parse(r.content); } catch { protocolDetail = null; } }
    }
  }
  //  §4.iq (البند ٤ من المراجعة) — رمزُ البروتوكول المعروف قبل الكتابة، والقيودُ الافتراضية لكلّ بروتوكول عمليةٍ في المكتبة فوق ما بلا رمز.
  const revisionCode = revision ? await (async () => {
    const o = revision.obj as any;
    const pid = o?.currentVersion?.protocolId ?? o?.previousPlan?.plan?.protocolId ?? o?.previousPlan?.gated?.protocolId ?? null;
    return pid ? (rows(await ex.execute(sql`SELECT code FROM physio_protocols WHERE id = ${pid}`))[0]?.code ?? null) : null;
  })() : null;
  const knownProtocolCode: string | null = fast?.protocolCode ?? revisionCode;
  const postOpByProtocol = (() => {
    if (!exam || exam.cancelled) return [] as { protocolCode: string; restrictions: ReturnType<typeof agentConstraintRuleLines>; cautions: string[] }[];
    const base = examConstraintsOfRow(exam, job.qa, { protocolCode: knownProtocolCode });
    const baseCautions = new Set(protocolDefaultConstraintsForCode(knownProtocolCode, a, { asOf: today }).cautions.map((c) => c.key));
    const out: { protocolCode: string; restrictions: ReturnType<typeof agentConstraintRuleLines>; cautions: string[] }[] = [];
    for (const code of POSTOP_PROTOCOL_CODES) {
      if (code === knownProtocolCode || !library.some((l) => l.code === code)) continue;
      const extra = examConstraintsOfRow(exam, job.qa, { protocolCode: code }).filter((c) => !base.some((b) => constraintIdentity(b) === constraintIdentity(c)));
      const cautions = protocolDefaultConstraintsForCode(code, a, { asOf: today }).cautions.filter((c) => !baseCautions.has(c.key)).map((c) => c.en);
      if (extra.length || cautions.length) out.push({ protocolCode: code, restrictions: agentConstraintRuleLines(extra), cautions });
    }
    return out;
  })();
  const payload: Record<string, unknown> = {
    task: revision ? REVISION_TASK_LINE : fast ? (protocolDetail ? FAST_TASK_LINE_INLINE(fast.protocolCode) : FAST_TASK_LINE(fast.protocolCode))
      : matched?.shortlist.length ? MATCHED_TASK_LINE(matched.shortlist[0].code, onDraft, Boolean(protocolDetail)) : onDraft
      ? "Write one physiotherapy treatment plan for this patient from the examination below. It is not signed yet: the examiner is filling it in now, answers your questions inside the form, and signs it after reading your plan."
      : "Write one physiotherapy treatment plan for this patient from the signed examination below.",
    today,
    patient: { ageYearsFile: num(p.age), ageYearsExam: core.ageYears ?? null, sex: core.sex ?? null, weightKg: core.weightKg ?? num(p.weight),
      heightCm: num(p.height), pregnant: core.pregnant ?? null, breastfeeding: core.breastfeeding ?? null },
    dates: datesOf(v2, today),
    exam: {
      form: (a as any)?.form ?? null, signedAt: exam.signedAt, diagnosis: redactAuthoredText(clip(exam.diagnosis, 4000), ids),
      chiefComplaint: redactAuthoredText(clip(exam.chiefComplaint, 4000), ids), clinicalFindings: redactAuthoredText(clip(exam.clinicalFindings, 4000), ids),
      plan: redactAuthoredText(clip(exam.plan, 4000), ids), notes: redactAuthoredText(clip(exam.notes, 4000), ids), text: examText,
      conditionGroup: core.group ?? null, condition: (v2?.module as any)?.condition ?? null, suggestedProtocolCodes: hint,
      //  §4.im — ما أرفقه الفاحص: نوعُه وشكلُه فقط هنا، والملفُّ نفسُه كتلةٌ بعد هذا السياق («ATTACHMENT n»).
      ...(exam.attachments?.length ? { attachments: exam.attachments.map((x, i) => ({ n: i + 1, kind: attachmentKindEn(x.kind),
        format: x.mime === "application/pdf" ? "pdf" : "image", pages: x.pages })) } : {}),
      ...(v3 ? {
        ruleset: "v3", groupConfirmed: examGroupConfirmed(a), gateInputsMissing: examGateInputsMissing(a), cautionInputsMissing: examCautionInputsMissing(a),
        askableFields, textSafetyHits: textSafetyHits(a, examSafetyTexts(exam, job.qa)),
        //  «بدايةُ الأعراض» غير معروف والنصُّ يذكر مدّة — يُسأل عنها (`core.onsetKind` · `core.onsetDate`)، ولا يُكتب للفاحص شيءٌ في الخطّة.
        ...(onsetTexts && onsetTextConflict(a, onsetTexts) ? { onsetTextConflict: true } : {}),
        //  «غير معروف / لم يُقَس» — قالها الفاحص: لا تُسأل ثانيةً، وتُعامَل بأسوأ قيمها، وتُذكر نقصاً في الخطّة (`assumptions`).
        unknownFields: Array.from(examUnknownSet(a)),
        mandatoryPrecautions: examPrecautions(a).map((x) => ({ deviceCode: x.deviceCode, en: x.en })),
      } : {}),
    },
    constraints: {
      forbiddenDevices: forbidden.map((f) => ({ deviceCode: f.deviceCode, deviceNameEn: devs.find((d) => d.code === f.deviceCode)?.name_en ?? f.deviceCode,
        reasonAr: f.reasonAr, source: f.source })),
      approverConstraints: constraints,
      //  واقعةُ ٣٢٩٠ — **قيودُ الحركة والتحميل الصريحة**: بندٌ يخالفها (نصُّ البطاقة أو جرعتُها أو البرنامجُ المنزليّ) لا يُعتمد — بوّابةٌ حتمية لا يرفعها إقرار.
      //  §4.iq (سليم Q8) — بالزاوية ونصّ القاعدة، وسطرُ الصلاة على الأرض لمن اعتادها.
      //  §4.iq (البند ٤ من المراجعة) — برمز البروتوكول حين يُعرف قبل الكتابة (المسارُ السريع، أو «التعديل» على نسخةٍ قائمة).
      explicitMovementRestrictions: agentConstraintRuleLines(examConstraintsOfRow(exam, job.qa, { protocolCode: knownProtocolCode }),
        { floorPrayerHabit: (readStoredAssessment(exam?.assessment) as any)?.module?.floorPrayer === "yes" }),
      //  سليم Q7 (§4.iq) — **تنبيهاتٌ بعد العملية لا تمنع** (الدورانُ الخارجيّ الخفيف بعد المدخل الخلفيّ، والثنيُ بلا تحميل بحسب الجرّاح):
      //  تُكتب في احتياطات الخطّة؛ والقيودُ نفسُها في `explicitMovementRestrictions` بنهايتها.
      postOpCautions: exam && !exam.cancelled
        ? protocolDefaultConstraintsForCode(knownProtocolCode, readStoredAssessment(exam.assessment), { asOf: baghdadTodayYmd() }).cautions.map((c) => c.en) : [],
      //  §4.iq (البند ٤ من المراجعة) — **ما يضيفه بروتوكولٌ بعينه** من القيود الافتراضية بعد العملية (الاستبدالان والرباطُ والكفّة يُعرفون برمزهم):
      //  البوّاباتُ والاعتمادُ تقرؤها برمز البروتوكول المكتوب، فيعرفها الكاتبُ قبل أن يختار — لا من ردّ البوّابات بعد جولةٍ ضائعة.
      ...(postOpByProtocol.length ? { postOpDefaultsByProtocol: postOpByProtocol } : {}),
    },
    history,
    //  الأجوبةُ نصٌّ كتبه موظّفٌ — تُنقّى كغيرها، **ولا اسمَ لمن أجاب**.
    //  §4.hb — في «التعديل» أجوبةُ سلسلة الوظائف السابقة (ما أُجيب على معاينةٍ أقدم يُقال إنّه قد يكون قديماً).
    qa: revision
      ? revision.priorAnswers.map((r) => ({ round: r.round, at: r.at, sameExamAsContext: r.sameExamAsContext,
        ...(r.sameExamAsContext ? {} : { note: "answered on an earlier exam — may be outdated (DATA)" }),
        answers: r.answers.map((a) => ({ id: a.id, questionAr: a.questionAr, affects: a.affects, answer: redactAuthoredText(a.answer, ids) })) }))
      : job.qa.map((r) => ({ round: r.round, at: r.at, answers: r.answers.map((a) => ({ id: a.id, questionAr: a.questionAr, affects: a.affects,
        answer: redactAuthoredText(a.answer, ids), ...(a.fields ? { fields: a.fields, writtenToExamVersion: a.examVersion ?? r.examVersion ?? null } : {}) })) })),
    ...(earlier.length ? { earlierAnswers: { note: "Answers given to earlier jobs on this same examination (DATA). The examination wins over any earlier answer: a field whose stillInExam is false was changed by the examiner.", rounds: earlier } } : {}),
    library: { protocols: library, ...(protocolDetail ? { protocolDetail } : {}),
      //  §4.ix — رموزٌ ودرجاتٌ وحدها: كيف طابق الخادمُ (`matchedOn` أسماءُ الحقول) — لا نصَّ من المعاينة.
      ...(matched?.shortlist.length ? { shortlist: matched.shortlist.map((m) => { const l = library.find((x) => x.id === m.id);
        return { id: m.id, code: m.code, titleEn: l?.titleEn ?? null, titleAr: l?.titleAr ?? null, approved: m.approved, origin: m.origin, score: m.score,
          ageGroup: l?.ageGroup ?? null, fromExamGroup: m.hint, matchedOn: m.matchedOn }; }) } : {}),
      lists: { exerciseKinds: EXERCISE_KINDS, bodyRegions: BODY_REGIONS, protocolCategories: PROTOCOL_CATEGORIES, ageGroups: AGE_GROUPS } },
    branch: { devices: devs.map((d) => ({ code: d.code, nameEn: d.name_en, nameAr: d.name_ar ?? V2_DEVICE_NAMES[d.code] ?? d.code, availableInBranch: branchDevices.has(String(d.code)) })) },
    btlCatalog: btlCatalogForModel(),
    rules: fast
      ? { questionsAvailable: false, webResearchAvailable: false, fastPath: { protocolCode: fast.protocolCode, reviewer: "deterministic gates only — no independent reviewer" } }
      : matched?.shortlist.length && !revision
      ? { questionsAvailable: false, ...(v3 ? { unconfirmedExamFacts: mustAsk } : {}), webResearchAvailable: false,
        protocolFirst: { candidates: matched.shortlist.map((m) => m.code), preferApproved: true, deeperResearch: "request_out_of_library_research" } }
      : revision
      ? { questionsAvailable: false, webBudget: { searches: WEB_SEARCH_BUDGET, fetches: WEB_FETCH_BUDGET, used: web, reached: web.searches >= WEB_SEARCH_BUDGET || web.fetches >= WEB_FETCH_BUDGET } }
      //  §4.iw — لا أسئلة: ما لم يُسجَّل يُذكر للكاتب ليخطّط حوله، والخادمُ يكتب تنبيهَه.
      : { questionsAvailable: false, ...(v3 ? { unconfirmedExamFacts: mustAsk } : {}),
        webBudget: { searches: WEB_SEARCH_BUDGET, fetches: WEB_FETCH_BUDGET, used: web, reached: web.searches >= WEB_SEARCH_BUDGET || web.fetches >= WEB_FETCH_BUDGET } },
  };
  const revisionRedacted = revision ? redactDeep(revision.obj, ids) : null;
  if (revisionRedacted) payload.revision = revisionRedacted;
  const attachmentBlocksOut = await attachmentBlocks(ex, exam.patientId, exam.attachments);
  return { exam, fingerprint: fingerprintOf(exam), ids, today, v3, askable: new Set(askableFields.map((f) => f.key)), askableFields, mustAsk, forbidden, constraints, library, knownDevices, branchDevices, initialUser: JSON.stringify(payload),
    revisionBlock: revision ? revisionBlockText(revision.scope, redactAuthoredText(revision.note, ids)) : null, revisionRedacted, attachmentBlocks: attachmentBlocksOut };
}

/** سياقُ البوّابة — يُعاد بناؤه طازجاً قبل كلّ تطبيق (البوّابةُ والممنوعُ والتوفّرُ تتغيّر). */
export async function buildGateContext(ex: any, p: { patientId: number; examId: number; branchId: number; protocolId: number | null;
  exerciseIds: number[]; fetched: Set<string>; searched: Set<string>; final: boolean; at?: string; agentGate: GateContext["agentGate"]; qa?: readonly QaRound[];
  /** §4.he — لقطةُ المسوّدة بدل المعاينة. */ subject?: ExamRow | null;
  /** §4.iz — ما طابقه التشخيصُ من بروتوكولاتٍ بلا مجموعة (`ExamConfirmInput.acceptedProtocolCodes`). */ acceptedProtocolCodes?: readonly string[] }): Promise<GateContext> {
  const exam = p.subject ?? await loadExam(ex, p.examId);
  const today = baghdadTodayYmd();
  const ids = await patientIds(ex, p.patientId);
  const constraints = exam ? await approverConstraints(ex, p.patientId, p.examId, ids) : [];
  const protocol = await loadGateProtocol(ex, p.protocolId);
  const exIds = [...p.exerciseIds, ...(protocol?.phases.flatMap((ph) => ph.exercises.map((x) => x.exerciseId)) ?? [])];
  return {
    agentGate: p.agentGate, forbidden: exam ? forbiddenOf(exam, constraints, today) : [],
    knownDeviceCodes: await knownDeviceCodes(ex), branchAvailable: await branchDeviceCodes(ex, p.branchId),
    protocol, exercises: await exerciseMap(ex, exIds), fetchedUrls: p.fetched, searchedUrls: p.searched,
    libraryIds: new Set((await libraryIndex(ex)).map((l) => l.id)), ids, final: p.final, at: p.at,
    examConfirm: exam && isExamV2(readStoredAssessment(exam.assessment)) && examRuleset(readStoredAssessment(exam.assessment)) === "v3"
      ? { exam: readStoredAssessment(exam.assessment), texts: examSafetyTexts(exam, p.qa ?? []), acceptedProtocolCodes: p.acceptedProtocolCodes ?? [], today } : null,
    examPrecautions: exam ? examPrecautions(readStoredAssessment(exam.assessment)) : [],
    //  §4.ix (المراجعة) — G13g: عملياتُ هذه المعاينة نفسِها (بلا رمز بروتوكول).
    examPostOp: exam ? postOpProcedures(readStoredAssessment(exam.assessment), null).procedures : [],
  };
}
