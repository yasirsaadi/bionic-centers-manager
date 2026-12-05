// **وظائفُ Opus — طبقةُ البيانات** (ترحيل ١٩٩، §4.ha الفقرة ٤). كلُّ انتقالٍ في معاملةٍ بسطر تدقيقٍ فيها (`logAudit` بـ`tx`)، وكلُّ ما يمسّ
// مريضاً تحت **قفله الاستشاريّ** (`lockPatientAgent`) — فطلبُ الاعتماد وقرارُه والتوقيعُ والتنقيحُ والإلغاءُ والحفظُ لا يتسابقون على حالٍ واحد.
// والانتقالاتُ التي يقوم بها العاملُ محروسةٌ بـ`locked_by` = هو و`status = 'running'`: صفرُ صفوفٍ ⟵ سرقها غيرُه، فيتركها صامتاً.
import { sql } from "drizzle-orm";
import { db } from "../db";
import { logAudit } from "../accounting/ledger";
import { notifyChange, notifyUser } from "../live/updates";
import { enqueueStaffEvent } from "../staff_telegram/outbox";
import {
  AUTO_TRIGGERS, isActiveJobStatus, providerBlockApplies, JOB_ERROR_TEXTS, JOB_MAX_FAILURES, MAX_QUESTION_ROUNDS, REVISE_TRIGGER, examConfirmFields, jobErrorDetailAr, validateAnswers,
  isOpusAwaiting, type AgentQuestion, type JobStatus, type JobTrigger, type QaRound, type ReviseScope,
} from "@shared/physio_agent";
import { EDIT_GATE_REASONS } from "@shared/physio_plan_edit_gates";
import { examAgentGate } from "../physio_exam_reviews/store";
import { examSafetyTexts, fingerprintOf, loadExam, newestAgentExamId } from "./context";
import { fastPathEligibility } from "@shared/physio_fast_path";
import { baghdadTodayYmd } from "@shared/visit_date";
import { contentFingerprint } from "./fingerprint";
import { costCapBlock, providerBlock } from "./cost";
import { agentEnabled } from "./model";
import { physioOfferingBranchIds } from "../physio_plans/store";
import { isExamV2 } from "@shared/physio_exam_v2";
import { readStoredAssessment } from "@shared/physio_initial_assessment";
import { GATE_REASONS, intensityInputsIssue } from "@shared/physio_agent_gates";
import { ExamAnswerError, writeAnswersToExamTx } from "./exam_answers";
import { autoAuthForExamTx, stampAuthTx, userAiDirectNow, type AiAuth } from "../physio_ai_access/auth";
const GATE_REASONS_ALL: Record<string, string> = { ...GATE_REASONS, ...EDIT_GATE_REASONS };

export class AgentJobError extends Error {
  constructor(public status: number, message: string, public code: string, public extra: Record<string, unknown> = {}) { super(message); }
}

//  `isAdmin` (§4.he C5): المسؤولُ يبدأ وظيفةً ولو بلغ الشهرُ الحدَّ الذي وضعه؛ والنظامُ والباقون لا.
export interface Actor { userId: number | null; name: string | null; ip?: string | null; userAgent?: string | null; isAdmin?: boolean }
export const SYSTEM_ACTOR: Actor = { userId: null, name: "Bionic AI" };

export interface JobRecord {
  id: number; patientId: number; examId: number; branchId: number; kind: string; trigger: JobTrigger; status: JobStatus; stage: string | null;
  stages: { stage: string; at: string; noteAr?: string | null }[]; timing: unknown[]; examFingerprint: string; questions: AgentQuestion[]; qa: QaRound[];
  questionRounds: number; failures: number; maxFailures: number; runs: number; runAfter: Date; lockedAt: Date | null; lockedBy: string | null;
  heartbeatAt: Date | null; cancelRequested: boolean; cancelReason: string | null; startedAt: Date | null; finishedAt: Date | null;
  errorCode: string | null; error: string | null; errorDetail: string | null; checkpoint: Record<string, any>; result: Record<string, any>;
  requestedBy: number | null; requestedByName: string | null; createdAt: Date; updatedAt: Date;
  //  ترحيل ٢٠٠ (§4.hb) — وظيفةُ «تعديل».
  planId: number | null; reviseScope: ReviseScope | null; reviseNote: string | null; baseVersion: number | null; baseJobId: number | null;
  proposalStatus: string | null; proposalReason: string | null; savedVersion: number | null; proposalDecidedByName: string | null; proposalDecidedAt: Date | null;
  //  ترحيل ٢٠٢ (§4.he) — وظيفةٌ على **مسوّدة** معاينة (`examId` = ٠ فيها، وبلا معاينة) ولقطتُها التي تعمل عليها.
  draftId: number | null; subjectSnapshot: Record<string, any> | null;
  //  ترحيل ٢٠٤ (§4.hf) — **مَن أذن لها**: مباشرٌ (`aiAuthUserId` وحده) أو طلبٌ معتمَد (`aiAuthRequestId` وطالبُه). يُعاد فحصُه عند التشغيل.
  aiAuthUserId: number | null; aiAuthRequestId: number | null;
  //  ترحيل ٢٢٠ (§4.hz) — المسارُ السريع، للتجربة وحدها.
  fastPath: boolean;
}
/** رقمُ معاينة الوظيفة — **ووظيفةُ المسوّدة لا معاينةَ لها**: كلُّ مسارٍ يقرأ المعاينةَ يتفرّع قبلها، ومَن نسي يسقط هنا بصوتٍ لا بصمت. */
export function examIdOf(j: Pick<JobRecord, "examId" | "draftId" | "id">): number {
  if (j.draftId != null || !j.examId) throw new Error(`physio agent job ${j.id} is bound to draft ${j.draftId} — it has no exam`);
  return j.examId;
}
const rows = (r: any): Record<string, any>[] => (r?.rows ?? []) as Record<string, any>[];
export function jobOf(r: Record<string, any>): JobRecord {
  return {
    id: Number(r.id), patientId: Number(r.patient_id), examId: r.exam_id == null ? 0 : Number(r.exam_id), branchId: Number(r.branch_id), kind: r.kind, trigger: r.trigger,
    status: r.status, stage: r.stage ?? null, stages: r.stages ?? [], timing: Array.isArray(r.timing) ? r.timing : [], examFingerprint: r.exam_fingerprint, questions: r.questions ?? [], qa: r.qa ?? [],
    questionRounds: Number(r.question_rounds), failures: Number(r.failures), maxFailures: Number(r.max_failures), runs: Number(r.runs),
    runAfter: r.run_after, lockedAt: r.locked_at ?? null, lockedBy: r.locked_by ?? null, heartbeatAt: r.heartbeat_at ?? null,
    cancelRequested: Boolean(r.cancel_requested), cancelReason: r.cancel_reason ?? null, startedAt: r.started_at ?? null, finishedAt: r.finished_at ?? null,
    errorCode: r.error_code ?? null, error: r.error ?? null, errorDetail: r.error_detail ?? null, checkpoint: r.checkpoint ?? {}, result: r.result ?? {},
    requestedBy: r.requested_by == null ? null : Number(r.requested_by), requestedByName: r.requested_by_name ?? null, createdAt: r.created_at, updatedAt: r.updated_at,
    planId: r.plan_id == null ? null : Number(r.plan_id), reviseScope: r.revise_scope ?? null, reviseNote: r.revise_note ?? null,
    baseVersion: r.base_version == null ? null : Number(r.base_version), baseJobId: r.base_job_id == null ? null : Number(r.base_job_id),
    proposalStatus: r.proposal_status ?? null, proposalReason: r.proposal_reason ?? null, savedVersion: r.saved_version == null ? null : Number(r.saved_version),
    proposalDecidedByName: r.proposal_decided_by_name ?? null, proposalDecidedAt: r.proposal_decided_at ?? null,
    draftId: r.draft_id == null ? null : Number(r.draft_id), subjectSnapshot: r.subject_snapshot ?? null,
    aiAuthUserId: r.ai_auth_user_id == null ? null : Number(r.ai_auth_user_id), aiAuthRequestId: r.ai_auth_request_id == null ? null : Number(r.ai_auth_request_id),
    fastPath: r.fast_path === true,
  };
}

/** **ما يُعرض من الوظيفة** — بلا نتيجتها الداخلية (المسوّداتُ والمراجعاتُ للمعتمِد من «الخطّة المقترحة» وحدها).
 *  ووظيفةُ «تعديل» (§4.hb): نوعُها ونطاقُها لكلّ قارئ، **وملاحظةُ المعتمِد وحالُ الاقتراح والسببُ المفصَّل للمعتمِد وحده**. */
export const REVISE_ENDED_TEXT = "انتهى طلبُ المعتمِد إلى Bionic AI";
export function jobView(j: JobRecord, planId: number | null = null, opts: { approver?: boolean } = {}) {
  const hideRevise = j.kind === "revise" && !opts.approver;
  return {
    id: j.id, examId: j.draftId ? null : j.examId, draftId: j.draftId, patientId: j.patientId, status: j.status, stage: j.stage, stages: j.stages, trigger: j.trigger,
    kind: j.kind, reviseScope: j.reviseScope,
    ...(opts.approver ? { reviseNote: j.reviseNote, proposalStatus: j.proposalStatus, proposalReason: j.proposalReason, baseVersion: j.baseVersion,
      savedVersion: j.savedVersion, errorDetailAr: jobErrorDetailAr(j.errorCode, j.errorDetail, GATE_REASONS_ALL) }
      //  **وما يكمله الفاحصُ في المعاينة يصله بأسمائه** (واقعةُ ٣٢٩٠): أسماءُ خاناتٍ لا ملاحظةُ معتمِد — بلاها يرى «أكمل مجموعةَ التشخيص» ولا يعرف ماذا.
      : j.errorCode === "exam_confirmation_needed" ? { errorDetailAr: jobErrorDetailAr(j.errorCode, j.errorDetail, GATE_REASONS_ALL) } : {}),
    //  طلبُ المالك ٢٠٢٦-١٢-٠٤ — **مفاتيحُ ما يكمله الفاحصُ** لكلّ قارئ (أسماءُ خاناتٍ لا ملاحظات): تُعلَّم بالأحمر ويُنزَل إليها.
    ...(j.errorCode === "exam_confirmation_needed" ? { errorFields: examConfirmFields(j.errorCode, j.errorDetail) } : {}),
    questions: j.status === "needs_answers" ? j.questions : [], questionRounds: j.questionRounds, qa: j.qa.map((r) => ({ round: r.round, at: r.at, byName: r.byName,
      ...(r.examVersion ? { examVersion: r.examVersion } : {}),
      answers: r.answers.map((a) => ({ id: a.id, questionAr: a.questionAr, answer: a.answer, ...(a.fields ? { fields: a.fields, examVersion: a.examVersion ?? null } : {}) })) })),
    failures: j.failures, maxFailures: j.maxFailures, cancelRequested: j.cancelRequested,
    //  وظيفةُ «تعديل» لغير المعتمِد: **نصٌّ ثابتٌ بلا ما كتبه Opus** — سببُ رفضه أو ما وجده قد يعيد ملاحظةَ المعتمِد بحرفها (§4.hb ٣.٦).
    errorCode: j.errorCode, error: hideRevise ? (j.errorCode ? JOB_ERROR_TEXTS[j.errorCode] ?? REVISE_ENDED_TEXT : null) : j.error,
    decline: j.status === "failed" && j.errorCode === "agent_declined" ? j.result?.decline ?? null : null,
    newFinding: j.status === "needs_exam_revision" && !hideRevise ? j.result?.newFinding ?? null : null,
    unresolvedCritical: j.errorCode === "unresolved_critical" ? [...(j.result?.unresolved?.reviewer ?? []), ...(j.result?.unresolved?.auditor ?? [])].filter((i: any) => i.severity === "critical") : [],
    //  أيُّ بوّابةٍ أوقفت الخطّة — بأسبابها العربية لا برموزها (الرموزُ في `error_detail`).
    blockingGates: j.status === "failed" && (j.errorCode === "gates_blocking" || j.errorCode === "empty_plan")
      ? Array.from(new Set(String(j.errorDetail ?? "").split(",").map((c) => c.trim()).filter(Boolean))).map((code) => ({ code, reasonAr: GATE_REASONS[code] ?? "بوّابةٌ حتمية" }))
      : [],
    startedAt: j.startedAt, finishedAt: j.finishedAt, createdAt: j.createdAt, requestedByName: j.requestedByName, planId,
  };
}

/** نقطةُ الاستئناف بعد أسئلة: بلا خطّةٍ مقبولة ولا مرحلة — العدّاداتُ والمصادرُ وحدها. */
export function questionCheckpoint(cp: Record<string, any> | null | undefined): Record<string, any> {
  const c = cp ?? {};
  return { ...(c.webCounts ? { webCounts: c.webCounts } : {}), ...(c.usage ? { usage: c.usage } : {}),
    ...(c.fetchedUrls ? { fetchedUrls: c.fetchedUrls } : {}), ...(c.searchedUrls ? { searchedUrls: c.searchedUrls } : {}) };
}

/** حالُ خطّة كلّ وظيفة (منتظرة · معتمَدة · …) بلا ما فيها — لملخّص صفّ المعاينة ولوح Opus. */
export async function planStatusesOfJobs(jobIds: number[], ex: any = db): Promise<Map<number, { planId: number; status: string }>> {
  const out = new Map<number, { planId: number; status: string }>();
  if (!jobIds.length) return out;
  const list = sql.join(jobIds.map((i) => sql`${i}`), sql`, `);
  //  وظيفةُ «تعديل» (§4.hb) — خطّتُها من `plan_id`.
  for (const r of rows(await ex.execute(sql`SELECT j.id AS job_id, p.id, p.status FROM physio_agent_jobs j JOIN physio_plans p ON p.id = j.plan_id
      WHERE j.id IN (${list})`))) out.set(Number(r.job_id), { planId: Number(r.id), status: String(r.status) });
  for (const r of rows(await ex.execute(sql`SELECT id, status, agent_job_id FROM physio_plans
      WHERE agent_job_id IN (${list})`))) out.set(Number(r.agent_job_id), { planId: Number(r.id), status: String(r.status) });
  return out;
}

/** **لماذا لا يُشغَّل Opus يدوياً الآن** — الفحوصُ نفسُها التي يردّ بها `enqueueTx` بلا كتابة، فلا يُعرض زرٌّ يردّه الخادمُ ٤٠٩.
 *  (الوظيفةُ النشطة تقولها حالُها، والتفعيلُ يقوله `enabled`.) */
export async function runBlocker(ex: any, examId: number): Promise<{ code: string; reason: string } | null> {
  const b = (code: string, reason: string) => ({ code, reason });
  const exam = await loadExam(ex, examId);
  if (!exam || exam.caseType !== "physiotherapy" || !isExamV2(readStoredAssessment(exam.assessment))) return b("not_v2", "ليست معاينةَ علاجٍ طبيعيّ على الاستمارة الإلزامية");
  if (exam.cancelled) return b("exam_cancelled", "المعاينةُ ملغاة");
  if (await patientTrashed(ex, exam.patientId)) return b("patient_deleted", "المريضُ في السلّة");
  if ((await newestAgentExamId(ex, exam.patientId)) !== exam.id) return b("not_newest", "وُقّعت بعدها معاينةٌ أحدث — يكتب Bionic AI من الأحدث وحدها");
  const gate = await examAgentGate(exam.id, ex);
  if (!gate.allowed) return b("gate_closed", gate.reason);
  if (await hasActivePlan(ex, exam.patientId)) return b("has_active_plan", HAS_ACTIVE_PLAN_TEXT);
  if (await awaitingOpusPlanOfExam(ex, exam.id)) return b("opus_plan_pending", "لهذه المعاينة خطّةُ Bionic AI تنتظر الاعتماد — يحذفها المعتمِدُ من «الخطّة المقترحة» إن أراد إعادتَها");
  const patient = rows(await ex.execute(sql`SELECT branch_id FROM patients WHERE id = ${exam.patientId}`))[0];
  const branchId = exam.branchId ?? (patient?.branch_id == null ? null : Number(patient.branch_id));
  if (!(await branchOk(ex, branchId))) return b("branch_unavailable", "فرعُ المعاينة لا يقدّم العلاجَ الطبيعي أو مغلقٌ مؤقتاً");
  return null;
}

export const HAS_ACTIVE_PLAN_TEXT = "للمريض خطّةٌ قائمة معتمَدة — يعدّلها المعتمِدُ من صفحة الخطّة (مباشرةً أو بطلبٍ إلى Bionic AI)";

export async function lockPatientAgent(tx: any, patientId: number): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('physio_agent_patient'), ${patientId})`);
}

export async function getJob(id: number, ex: any = db): Promise<JobRecord | null> {
  const r = rows(await ex.execute(sql`SELECT * FROM physio_agent_jobs WHERE id = ${id}`))[0];
  return r ? jobOf(r) : null;
}
/**
 * **آخرُ وظيفةٍ للمعاينة** — ووظيفةُ المسوّدة التي وُقّعت منها هذه المعاينة (المراجعة): ما أوقف فيه Bionic AI الاستمارةَ (رفضٌ، ما لم تسجّله،
 * بوّاباتٌ مانعة) يبقى ظاهراً على بطاقة المعاينة ولوحها بعد التوقيع، بزرّ «أعد» الصريح كأيّ وظيفةٍ قرّرت على المعاينة نفسِها.
 * واقتراحُها الناجح ليس خطّة (يُتبنّى بوظيفةٍ أحدث أو يُكتب من جديد) فلا يُعرض. والتجربةُ (C6) لا تظهر.
 */
export async function latestJobOfExam(examId: number, ex: any = db): Promise<JobRecord | null> {
  return (await latestJobsOfExams([examId], ex)).get(examId) ?? null;
}
export async function latestJobsOfExams(examIds: number[], ex: any = db): Promise<Map<number, JobRecord>> {
  const out = new Map<number, JobRecord>();
  if (!examIds.length) return out;
  for (const r of rows(await ex.execute(sql`SELECT DISTINCT ON (x.exam_key) * FROM (
        SELECT j.*, COALESCE(j.exam_id, d.signed_exam_id) AS exam_key FROM physio_agent_jobs j
          LEFT JOIN physio_exam_drafts d ON d.id = j.draft_id AND d.status = 'signed'
         WHERE j.kind <> 'eval' AND (j.draft_id IS NULL OR j.status <> 'succeeded')) x
      WHERE x.exam_key IN (${sql.join(examIds.map((i) => sql`${i}`), sql`, `)}) ORDER BY x.exam_key, x.id DESC`))) out.set(Number(r.exam_key), jobOf(r));
  return out;
}
/** خطّةُ الوظيفة: التي كتبتها (`agent_job_id`) أو — لوظيفة «تعديل» — التي تعمل عليها (`plan_id`)، فيرى الفاحصُ حالَ الخطّة على لوح Opus. */
export async function planIdOfJob(jobId: number, ex: any = db): Promise<number | null> {
  const r = rows(await ex.execute(sql`SELECT COALESCE((SELECT id FROM physio_plans WHERE agent_job_id = ${jobId}),
      (SELECT j.plan_id FROM physio_agent_jobs j JOIN physio_plans p ON p.id = j.plan_id WHERE j.id = ${jobId})) AS id`))[0];
  return r?.id == null ? null : Number(r.id);
}
export async function activeJobOfPatient(ex: any, patientId: number): Promise<JobRecord | null> {
  const r = rows(await ex.execute(sql`SELECT * FROM physio_agent_jobs WHERE patient_id = ${patientId} AND status IN ('queued','running','needs_answers') AND kind <> 'eval' LIMIT 1`))[0];
  return r ? jobOf(r) : null;
}
export async function hasActivePlan(ex: any, patientId: number): Promise<boolean> {
  return rows(await ex.execute(sql`SELECT 1 FROM physio_plans WHERE patient_id = ${patientId} AND status = 'approved' LIMIT 1`)).length > 0;
}
export async function awaitingOpusPlanOfExam(ex: any, examId: number): Promise<{ id: number; stale: string | null } | null> {
  const r = rows(await ex.execute(sql`SELECT id, opus_stale_reason FROM physio_plans WHERE source_exam_id = ${examId} AND origin = 'opus'
      AND status IN ('draft','pending','returned') ORDER BY id DESC LIMIT 1`))[0];
  return r ? { id: Number(r.id), stale: r.opus_stale_reason ?? null } : null;
}

const audit = (tx: any, jobId: number, action: string, actor: Actor, branchId: number | null, newValues: unknown, notes?: string, oldValues?: unknown) =>
  logAudit({ entityType: "physio_agent_job", entityId: jobId, action, userId: actor.userId, userName: actor.name, branchId, newValues, oldValues,
    notes: notes ?? null, ipAddress: actor.ip ?? null, userAgent: actor.userAgent ?? null, tx });

async function patientTrashed(ex: any, patientId: number): Promise<boolean> {
  const r = rows(await ex.execute(sql`SELECT deleted_at FROM patients WHERE id = ${patientId}`))[0];
  return !r || r.deleted_at != null;
}
async function branchOk(ex: any, branchId: number | null): Promise<boolean> {
  if (!branchId) return false;
  const offering = await physioOfferingBranchIds();
  if (!offering.has(branchId)) return false;
  const r = rows(await ex.execute(sql`SELECT temporarily_closed FROM branches WHERE id = ${branchId}`))[0];
  return Boolean(r) && !r.temporarily_closed;
}

/** أسبابُ إلغاءٍ يفرضها النظامُ على الوظيفة لا قرارٌ فيها — وظيفتُها لا تمنع إعادةَ المحاولة على البصمة نفسِها. */
export const SYSTEM_CANCEL_REASONS = new Set(["gate_closed", "superseded_by_newer_exam", "exam_changed", "exam_cancelled", "patient_deleted", "patient_merged",
  //  §4.he — ما أغلق المسوّدةَ تحت وظيفتها (التوقيعُ قبل الأجوبة، معاينةٌ وُقّعت من بابٍ آخر، طلبٌ أُلغي).
  "draft_signed", "draft_superseded", "draft_closed",
  //  §4.hf — أُطفئ إذنُها (المفتاحُ أو الاعتماد) قبل أن تعمل.
  "ai_access_revoked"]);

export type EnqueueResult = { job: JobRecord } | { skipped: string; reason: string; existing?: JobRecord };

/** **وضعُ وظيفةٍ في الطابور** (§4.ha ٤.٣) — داخل معاملة المُستدعي وقفلِ مريضه. التلقائيُّ يتخطّى بصمت، واليدويُّ يُردّ بالسبب. */
export async function enqueueTx(tx: any, p: { examId: number; trigger: JobTrigger; actor: Actor; strictFingerprint?: boolean; discardPlanId?: number | null;
  /** §4.he — **تبنّي ما كتبه Bionic AI على المسوّدة** (`draft_adopted`): الوظيفةُ تبدأ من نقطة الحفظ بخطّته ومراجعاته وأجوبته — بلا نداءٍ للنموذج،
   *  والبوّاباتُ النهائية على المعاينة الموقّعة في الحفظ (`createPlanFromAgentTx`). */
  seed?: { fromJob: JobRecord } | null;
  /** §4.hf — **إذنُ الباب اليدويّ** (`aiUseAuthTx`) — بلاه لا تُوضع وظيفةٌ يدوية؛ والتلقائيُّ يرث إذنَ سلسلته (`autoAuthForExamTx`). */
  auth?: AiAuth | null }): Promise<EnqueueResult> {
  return enqueueInnerTx(tx, p);
}
/**
 * **«طُلب Bionic AI لهذه المعاينة»** (§4.he — تحديثُ المالك ٢٠٢٦-١١-٢٩: «لا وظيفةَ تلقائية بعد توقيع أيّ معاينةٍ جديدة»): وظيفةٌ ما (غيرُ تجربة) على المعاينة
 * نفسِها أو على مسوّدةٍ وُقّعت منها. فالمُطلِقُ التلقائيّ (التوقيعُ · اعتمادُ العلامة · التنقيح · المصالحة) **يكمل طلباً صريحاً ولا يبدأ واحداً**:
 * معاينةٌ وُقّعت بلا زرّ لا يكتب لها أحد، وما سأل فيه Bionic AI أو وجد ما لم تسجّله يعود بعد التنقيح كما كان. والمعاينةُ القديمة على الإنتاج (كلُّ ما قبل النشر
 * كان تلقائياً) لها وظائفُها، فتكمل كما كانت.
 */
export async function aiRequestedForExamTx(tx: any, examId: number): Promise<boolean> {
  return rows(await tx.execute(sql`SELECT 1 FROM physio_agent_jobs j WHERE j.kind <> 'eval'
      AND (j.exam_id = ${examId} OR j.draft_id IN (SELECT d.id FROM physio_exam_drafts d WHERE d.signed_exam_id = ${examId})) LIMIT 1`)).length > 0;
}
async function enqueueInnerTx(tx: any, p: Parameters<typeof enqueueTx>[1]): Promise<EnqueueResult> {
  const skip = (skipped: string, reason: string, existing?: JobRecord): EnqueueResult => ({ skipped, reason, existing });
  if (!agentEnabled()) return skip("disabled", "وكيلُ Bionic AI غيرُ مفعّل (لا مفتاحَ لخدمة Bionic AI)");
  const exam = await loadExam(tx, p.examId, true);
  if (!exam || exam.caseType !== "physiotherapy" || !isExamV2(readStoredAssessment(exam.assessment))) return skip("not_v2", "ليست معاينةَ علاجٍ طبيعيّ على الاستمارة الإلزامية");
  if (exam.cancelled) return skip("exam_cancelled", "المعاينةُ ملغاة");
  if (await patientTrashed(tx, exam.patientId)) return skip("patient_deleted", "المريضُ في السلّة");
  if ((await newestAgentExamId(tx, exam.patientId)) !== exam.id) return skip("not_newest", "ليست أحدثَ معاينة علاجٍ طبيعيّ للمريض");
  const gate = await examAgentGate(exam.id, tx);
  if (!gate.allowed) return skip("gate_closed", gate.reason);
  const active = await activeJobOfPatient(tx, exam.patientId);
  if (active) return skip("job_active", "Bionic AI يعمل على خطّةٍ لهذا المريض الآن", active);
  if (await hasActivePlan(tx, exam.patientId)) return skip("has_active_plan", HAS_ACTIVE_PLAN_TEXT);
  const fp = fingerprintOf(exam);
  //  §4.he — ووظائفُ المسوّدة التي وُقّعت منها هذه المعاينة تُقرأ مع وظائفها: بصمتُها بصمةُ المحتوى (`contentFingerprint`) لا بصمةُ الصفّ.
  const cfp = contentFingerprint(exam);
  const awaiting = await awaitingOpusPlanOfExam(tx, exam.id);
  const auto = AUTO_TRIGGERS.includes(p.trigger);
  //  §4.he — **لا وظيفةَ تلقائية لمعاينةٍ لم يُطلب لها Bionic AI** (`aiRequestedForExamTx`)؛ والتبنّي تتمّةُ طلبٍ صريح في الاستمارة.
  if (auto && p.trigger !== "draft_adopted" && !(await aiRequestedForExamTx(tx, exam.id))) return skip("ai_not_requested", JOB_ERROR_TEXTS.ai_not_requested);
  //  §4.hf (مراجعةُ المرحلة) — **وكلُّ وظيفةٍ بإذن**: اليدويّةُ بإذن بابها، والتبنّي بإذن وظيفة المسوّدة، والتلقائيّةُ بالفاعل المباشر أو بإذن سلسلتها
  //  ما دام قائماً (والتنقيحُ يرثه صاحبُه وحده) — فزميلٌ بلا مفتاح يصحّح معاينةً بدأها المسؤولُ لا يُطلق تشغيلاً مدفوعاً.
  const auth = await (async (): Promise<AiAuth | null> => {
    if (p.auth) return p.auth;
    if (!auto) return null;
    const seedJob = p.seed?.fromJob ?? null;
    if (seedJob && (seedJob.aiAuthUserId != null || seedJob.aiAuthRequestId != null)) return { userId: seedJob.aiAuthUserId, requestId: seedJob.aiAuthRequestId };
    if (seedJob && seedJob.aiAuthUserId == null && seedJob.aiAuthRequestId == null && await userAiDirectNow(tx, seedJob.requestedBy)) return { userId: seedJob.requestedBy, requestId: null };
    return autoAuthForExamTx(tx, { examId: exam.id, patientId: exam.patientId, actorUserId: p.actor.userId, trigger: p.trigger });
  })();
  if (!auth) return skip("ai_approval_required", JOB_ERROR_TEXTS.ai_approval_required);
  //  §4.he (C5) — الحدُّ الشهريّ: بلغه الشهرُ ⟵ لا وظيفةَ جديدة إلّا بيد المسؤول (والتبنّي بلا نداءٍ للنموذج فلا كلفة).
  if (p.trigger !== "draft_adopted") { const cap = await costCapBlock(Boolean(p.actor.isAdmin), tx); if (cap) return skip(cap.code, cap.reason); }
  //  §4.he التكملة ٢ — **حدُّ المنصّة أو الرصيدُ النافد قائم** ⟵ لا وظيفةَ تلقائية (لا حلقةَ إعاداتٍ تصطدم بالحدّ نفسِه)؛ والضغطةُ الصريحة تمرّ —
  //  هي ما يتحقّق بعد رفع الحدّ، وجولتُها الناجحة ترفع المنع. والتبنّي بلا نداءٍ للنموذج.
  //  مراجعةُ المرحلة — **والتوقيعُ بيد إنسان يمرّ** (`exam_signed` بفاعلٍ له حساب): تتمّةُ ضغطة Bionic AI في الاستمارة، وظيفةٌ واحدة لكلّ توقيع فلا حلقة،
  //  والمسؤولُ عند التوقيع كما كان (§4.he) — ولا «يكتب الآن» بلا وظيفة. أمّا `exam_signed` من العامل (`SYSTEM_ACTOR`) فتلقائيّ.
  //  التكملة ٣ — القاعدةُ نفسُها في `claimOne` (`providerBlockApplies` · `providerBlockedJobSql`): ما وُضع قبل المنع لا يُؤخذ ما دام قائماً.
  if (providerBlockApplies(p.trigger, p.actor.userId)) { const pb = await providerBlock(tx); if (pb) return skip(pb.code, pb.reason); }
  if (awaiting) {
    if (p.discardPlanId && p.discardPlanId === awaiting.id) {
      await tx.execute(sql`DELETE FROM physio_plans WHERE id = ${awaiting.id}`);
      await logAudit({ entityType: "physio_plan", entityId: awaiting.id, action: "discard_for_rerun", userId: p.actor.userId, userName: p.actor.name,
        branchId: exam.branchId, newValues: { examId: exam.id }, notes: "حُذفت خطّةُ Bionic AI المنتظرة لتُعاد كتابتُها", ipAddress: p.actor.ip ?? null,
        userAgent: p.actor.userAgent ?? null, tx });
    } else if (!(auto && awaiting.stale)) {
      return skip("opus_plan_pending", "لهذه المعاينة خطّةُ Bionic AI تنتظر الاعتماد");
    }
  }
  if (auto) {
    const prev = rows(await tx.execute(sql`SELECT j.status, j.error_code, j.cancel_reason, j.draft_id,
        CASE WHEN j.draft_id IS NULL THEN j.exam_fingerprint WHEN j.exam_fingerprint = ${cfp} THEN ${fp} ELSE 'draft:' || j.exam_fingerprint END AS exam_fingerprint,
        pl.opus_stale_reason AS plan_stale
      FROM physio_agent_jobs j
      LEFT JOIN physio_plans pl ON pl.agent_job_id = j.id
        OR (pl.origin = 'opus' AND pl.source_exam_id = j.exam_id
            AND EXISTS (SELECT 1 FROM physio_agent_jobs r WHERE r.id = pl.agent_job_id AND r.kind = 'revise' AND r.plan_id = pl.id))
      WHERE (j.exam_id = ${exam.id} OR j.draft_id IN (SELECT d.id FROM physio_exam_drafts d WHERE d.signed_exam_id = ${exam.id}))
        AND j.kind = 'write' ORDER BY j.id DESC`));
    //  ما ألغاه النظامُ لا لقرارٍ في الخطّة (البوّابةُ أُغلقت ثمّ فُتحت، معاينةٌ أحدث أُلغيت…) ليس «تشغيلاً» — مراجعةُ Codex؛
    //  ولا وظيفةٌ نجحت وخطّتُها قدُمت (معاينةٌ أحدث جعلتها قديمة ثمّ أُلغيت فعادت هذه الأحدث) — فالخطّةُ القديمة لا تُعتمد ولا بديلَ لها.
    const tried = (j: Record<string, any>) => !(j.status === "cancelled" && SYSTEM_CANCEL_REASONS.has(String(j.cancel_reason ?? j.error_code ?? "")))
      && !(j.status === "succeeded" && j.plan_stale != null);
    if (p.strictFingerprint && prev.some((j) => j.exam_fingerprint === fp && tried(j))) return skip("already_tried", "جرى تشغيلٌ على هذه المعاينة بنصّها");
    //  الفحصُ الشامل (٢٠٢٦-١٢-٠١) — **إلغاءُ المستخدم قرار**: آخرُ وظيفةٍ لمسوّدة هذه المعاينة، أو لها بنصّها نفسِه، ألغاها إنسانٌ بيده ⟵ لا يعيدها مُطلِقٌ تلقائيّ
    //  (التوقيعُ · اعتمادُ العلامة · التنقيح · المصالحة) بكلفتها؛ وتُطلب من بطاقة المعاينة إن أرادها.
    //  وما أُلغي على المعاينة نفسِها ثمّ نُقّحت بنصٍّ جديد يُكتب على الجديد كما كان (مراجعةُ Codex — N.8d): الإلغاءُ لنصٍّ بعينه.
    if (prev[0] && prev[0].status === "cancelled" && String(prev[0].cancel_reason ?? prev[0].error_code ?? "") === "cancelled_by_user"
      && (prev[0].draft_id != null || prev[0].exam_fingerprint === fp)) {
      return skip("cancelled_by_user", "ألغيتَ Bionic AI لهذه المعاينة — يُطلب من بطاقتها إن أردتَه");
    }
    //  §4.he — وقرارُ وظيفة المسوّدة على المحتوى نفسِه قرارٌ في المعاينة (رفضٌ، ما لم تسجّله، تأكيدُ خانات، بوّاباتٌ مانعة) — فلا يُعاد بكلفته عند التوقيع.
    const draftDecided = (j: Record<string, any>) => j.draft_id != null && j.status === "failed"
      && ["exam_confirmation_needed", "gates_blocking", "empty_plan", "unresolved_critical"].includes(String(j.error_code ?? ""));
    if (p.trigger !== "draft_adopted" && prev.some((j) => j.exam_fingerprint === fp && (j.status === "needs_exam_revision" || (j.status === "failed" && j.error_code === "agent_declined") || draftDecided(j)))) {
      return skip("already_decided", "قرّر Bionic AI في هذه المعاينة بنصّها من قبل");
    }
    if (prev.some((j) => j.exam_fingerprint === fp && j.status === "succeeded") && awaiting && !awaiting.stale) return skip("already_planned", "كُتبت خطّةٌ لهذه المعاينة");
  }
  const patient = rows(await tx.execute(sql`SELECT branch_id FROM patients WHERE id = ${exam.patientId}`))[0];
  const branchId = exam.branchId ?? (patient?.branch_id == null ? null : Number(patient.branch_id));
  if (!(await branchOk(tx, branchId))) return skip("branch_unavailable", "فرعُ المعاينة لا يقدّم العلاجَ الطبيعي أو مغلقٌ مؤقتاً");
  const seed = p.seed?.fromJob ?? null;
  const ins = rows(await tx.execute(sql`
    INSERT INTO physio_agent_jobs (patient_id, exam_id, branch_id, trigger, exam_fingerprint, max_failures, requested_by, requested_by_name, qa, question_rounds, checkpoint)
    VALUES (${exam.patientId}, ${exam.id}, ${branchId}, ${p.trigger}, ${fp}, ${JOB_MAX_FAILURES}, ${p.actor.userId}, ${p.actor.name},
      ${JSON.stringify(seed?.qa ?? [])}::jsonb, ${seed?.questionRounds ?? 0}, ${JSON.stringify(seed ? adoptionCheckpoint(seed) : {})}::jsonb)
    RETURNING *`))[0];
  await stampAuthTx(tx, Number(ins.id), auth);
  const job = jobOf({ ...ins, ai_auth_user_id: auth.userId, ai_auth_request_id: auth.requestId });
  await audit(tx, job.id, "enqueue", p.actor, branchId, { examId: exam.id, patientId: exam.patientId, trigger: p.trigger, ...(seed ? { adoptedFromJobId: seed.id } : {}) },
    seed ? `تُتبنّى خطّةُ Bionic AI التي كتبها في المسوّدة (الوظيفة #${seed.id}) على المعاينة #${exam.id}`
      : `وُضعت وظيفةُ Bionic AI لكتابة خطّة المعاينة #${exam.id} (${p.trigger})`);
  return { job };
}

/**
 * **«أعِد التجربة بالإعدادات الحالية»** (§4.he — C6، للمسؤول وحده): وظيفةٌ `eval` على معاينةٍ موقّعة بالإعدادات الحالية (الأدواتُ والميزانيةُ والعمق)،
 * **لا تكتب خطّةً ولا نسخةً ولا في المعاينة ولا تنبّه أحداً** (`finishEvalRun`)، وخارجَ «وظيفةٍ نشطةٍ واحدة للمريض» — فتجربةُ المالك لا تحجز مريضاً.
 * والبوّابةُ تبقى: علامةٌ حمراء لم تُعتمد لا تُتجاوز لتجربة. وتجربةٌ نشطةٌ واحدة لكلّ معاينة (`uq_paj_one_active_eval`).
 */
export async function enqueueEvalTx(tx: any, p: { examId: number; baseJobId: number | null; actor: Actor; fast?: boolean }): Promise<JobRecord> {
  if (!agentEnabled()) throw new AgentJobError(503, "وكيلُ Bionic AI غيرُ مفعّل (لا مفتاحَ لخدمة Bionic AI)", "disabled");
  const exam = await loadExam(tx, p.examId, true);
  if (!exam || exam.caseType !== "physiotherapy" || !isExamV2(readStoredAssessment(exam.assessment))) throw new AgentJobError(409, "ليست معاينةَ علاجٍ طبيعيّ على الاستمارة الإلزامية", "not_v2");
  if (exam.cancelled) throw new AgentJobError(409, "المعاينةُ ملغاة", "exam_cancelled");
  if (await patientTrashed(tx, exam.patientId)) throw new AgentJobError(409, "المريضُ في السلّة", "patient_deleted");
  const gate = await examAgentGate(exam.id, tx);
  if (!gate.allowed) throw new AgentJobError(409, gate.reason, "gate_closed");
  const busy = rows(await tx.execute(sql`SELECT id FROM physio_agent_jobs WHERE exam_id = ${exam.id} AND kind = 'eval' AND status IN ('queued','running','needs_answers') LIMIT 1`))[0];
  if (busy) throw new AgentJobError(409, "تجربةٌ على هذه المعاينة تعمل الآن", "eval_active", { jobId: Number(busy.id) });
  const patient = rows(await tx.execute(sql`SELECT branch_id FROM patients WHERE id = ${exam.patientId}`))[0];
  const branchId = exam.branchId ?? (patient?.branch_id == null ? null : Number(patient.branch_id));
  if (!(await branchOk(tx, branchId))) throw new AgentJobError(409, "فرعُ المعاينة لا يقدّم العلاجَ الطبيعي أو مغلقٌ مؤقتاً", "branch_unavailable");
  //  §4.hz — المسارُ السريع: الأهليةُ تُفحص هنا قبل أيّ نداءٍ للنموذج، وخروجُها بأسبابه (ويُعاد فحصُها عند التشغيل).
  if (p.fast) {
    const v = fastPathEligibility(readStoredAssessment(exam.assessment), { today: baghdadTodayYmd(), texts: examSafetyTexts(exam) });
    if (!v.eligible) throw new AgentJobError(409, `لا تصلح للمسار السريع: ${v.exits.map((x) => x.ar).join(" · ")}`, "fast_path_ineligible", { exits: v.exits });
  }
  const ins = rows(await tx.execute(sql`
    INSERT INTO physio_agent_jobs (patient_id, exam_id, branch_id, kind, trigger, exam_fingerprint, max_failures, requested_by, requested_by_name, base_job_id, fast_path)
    VALUES (${exam.patientId}, ${exam.id}, ${branchId}, 'eval', 'eval', ${fingerprintOf(exam)}, 1, ${p.actor.userId}, ${p.actor.name}, ${p.baseJobId}, ${p.fast === true})
    RETURNING *`))[0];
  //  التجربةُ للمسؤول وحده — وإذنُها المسؤولُ نفسُه (يُعاد فحصُه عند التشغيل).
  await stampAuthTx(tx, Number(ins.id), { userId: p.actor.userId, requestId: null });
  const job = jobOf({ ...ins, ai_auth_user_id: p.actor.userId, ai_auth_request_id: null });
  await audit(tx, job.id, "enqueue_eval", p.actor, branchId, { examId: exam.id, baseJobId: p.baseJobId },
    `${p.fast ? "تجربةُ المسار السريع لـ Bionic AI" : "تجربةُ Bionic AI بالإعدادات الحالية"} على المعاينة #${exam.id}${p.baseJobId ? ` (مقارنةً بالوظيفة #${p.baseJobId})` : ""} — بلا خطّةٍ ولا كتابة`);
  return job;
}

/** **نقطةُ استئنافٍ من وظيفة المسوّدة** (§4.he) — الخطّةُ المقبولة ومراجعاتُها ومصادرُها ومرحلةُ «الحفظ»: فلا كاتبَ ولا مراجعَ يُستدعى ثانيةً. */
export function adoptionCheckpoint(from: JobRecord): Record<string, any> {
  const r = from.result ?? {};
  const pr = r.proposal ?? {};
  return { stage: "saving", accepted: pr.accepted ?? null, acceptedGated: pr.acceptedGated ?? null, drafts: r.drafts ?? [], reviews: r.reviews ?? [],
    audits: r.audits ?? [], gateLog: r.gateLog ?? [], unresolved: r.unresolved ?? { reviewer: [], auditor: [] }, fetchedUrls: r.fetchedUrls ?? [],
    searchedUrls: r.searchedUrls ?? [], ...(r.usage?.web ? { webCounts: r.usage.web } : {}), adoptedFromJobId: from.id,
    //  §4.iy — طريقُ الكتابة وتخطّي المراجع يعبران التبنّي: فالوظيفةُ المتبنّية تكتب الطريقَ نفسَه في سجلّها (كان يُكتب «library»).
    ...(r.reviewSkipped === "matched" ? { reviewSkipped: "matched" } : {}),
    ...(r.protocolFirst && typeof r.protocolFirst === "object" ? { pf: {
      passMode: r.protocolFirst.path === "matched" || r.protocolFirst.path === "out_of_library" ? r.protocolFirst.path : "library",
      switchedToOol: r.protocolFirst.switchedToOol === true,
      startMode: typeof r.protocolFirst.startMode === "string" ? r.protocolFirst.startMode : null,
      candidates: Array.isArray(r.protocolFirst.candidates) ? r.protocolFirst.candidates : [],
    } } : {}) };
}

/** **إلغاءُ الوظائف النشطة** — المنتظرةُ تُلغى في الحال، والعاملةُ يُطلب إيقافُها (`cancel_requested`) فيوقفها النبضُ التالي؛ و`hard` يلغيها في الحال (الدمج). */
export async function cancelActiveJobsTx(tx: any, p: { patientId: number; examId?: number | null; exceptExamId?: number | null; draftId?: number | null; reason: string; actor: Actor; hard?: boolean;
  /** المراجعة — وظيفةٌ بعينها (التجربةُ تُلغى بزرّها). */ jobId?: number | null;
  /** المراجعة — والتجاربُ معها (السلّةُ والدمج: لا تجربةَ تجري على مريضٍ ذهب). */ includeEval?: boolean;
  /** §4.hf (مراجعةُ المرحلة) — وظائفُ المعاينات وحدها: ما يكتبه Bionic AI في الاستمارة المفتوحة (`exam_id` فارغ) لا تُلغيه معاينةٌ أحدث. */ examOnly?: boolean }): Promise<number[]> {
  //  §4.he — `exceptExamId` لا يلمس وظائفَ المسوّدة (`exam_id` فيها فارغ): معاينةٌ أحدث لا تُلغي ما يكتبه Bionic AI في الاستمارة المفتوحة.
  //  §4.he (C6) — التجربةُ خارجَ هذا (لا تحجز المريضَ ولا تُلغيها معاينةٌ أحدث — تعمل على المعاينة كما هي ولا تكتب شيئاً) — إلّا بزرّها أو بذهاب المريض.
  const list = rows(await tx.execute(sql`SELECT * FROM physio_agent_jobs WHERE patient_id = ${p.patientId} AND status IN ('queued','running','needs_answers')
     ${p.jobId ? sql`AND id = ${p.jobId}` : p.includeEval ? sql`` : sql`AND kind <> 'eval'`}
     ${p.examId ? sql`AND exam_id = ${p.examId}` : sql``} ${p.exceptExamId ? sql`AND exam_id <> ${p.exceptExamId}` : sql``}
     ${p.draftId ? sql`AND draft_id = ${p.draftId}` : sql``} ${p.examOnly ? sql`AND exam_id IS NOT NULL` : sql``} FOR UPDATE`)).map(jobOf);
  const text = JOB_ERROR_TEXTS[p.reason] ?? p.reason;
  for (const j of list) {
    if (j.status === "running" && !p.hard) {
      await tx.execute(sql`UPDATE physio_agent_jobs SET cancel_requested = true, cancel_reason = ${p.reason}, updated_at = now() WHERE id = ${j.id}`);
    } else {
      await tx.execute(sql`UPDATE physio_agent_jobs SET status = 'cancelled', cancel_requested = ${j.status === "running"}, cancel_reason = ${p.reason},
        error_code = ${p.reason}, error = ${text}, finished_at = now(), locked_by = NULL, locked_at = NULL, updated_at = now() WHERE id = ${j.id}`);
    }
    await audit(tx, j.id, j.status === "running" && !p.hard ? "cancel_requested" : "cancel", p.actor, j.branchId, { reason: p.reason, from: j.status }, text);
    //  §4.hb — طلبُ المعتمِد إلى Opus أُلغي لتغيّر المعاينة: يُقال له ليعيد طلبَه إن بقي لازماً (الملاحظةُ لا تنتقل إلى وظيفةٍ تلقائية).
    if (!(j.status === "running" && !p.hard)) await lostRequestNoticeTx(tx, j, p.reason);
  }
  return list.map((j) => j.id);
}

export const LOST_REQUEST_REASONS = ["exam_changed", "superseded_by_newer_exam", "exam_cancelled", "gate_closed", "new_finding", "base_version_changed"];
/** **إشعارُ الطلب الضائع** — وظيفةُ «تعديل» انتهت لتغيّر المعاينة أو لحفظ نسخةٍ أحدث قبلها: المعتمِدون وحدهم، برابط الخطّة. */
export async function lostRequestNoticeTx(tx: any, j: Pick<JobRecord, "kind" | "planId" | "patientId" | "branchId">, code: string): Promise<void> {
  if (j.kind !== "revise" || !LOST_REQUEST_REASONS.includes(code)) return;
  const line = code === "base_version_changed"
    ? "⚠️ حُفظت نسخةٌ أحدث من الخطّة فأُلغي طلبُك إلى Bionic AI — أعد طلبك على النسخة الجديدة إن بقي لازماً"
    : "⚠️ عُدّلت المعاينة فأُلغي طلبُك إلى Bionic AI — أعد طلبك إن بقي لازماً";
  await notifyApproversTx(tx, j as JobRecord, line, j.planId ? `/physio/plans/${j.planId}` : `/patients/${j.patientId}`);
}

/** وظيفةُ «تعديل» نشطة على هذه الخطّة؟ */
export async function activeReviseJobOfPlan(ex: any, planId: number, scope?: ReviseScope): Promise<JobRecord | null> {
  const r = rows(await ex.execute(sql`SELECT * FROM physio_agent_jobs WHERE plan_id = ${planId} AND kind = 'revise' AND status IN ('queued','running','needs_answers')
    ${scope ? sql`AND revise_scope = ${scope}` : sql``} LIMIT 1`))[0];
  return r ? jobOf(r) : null;
}

/**
 * **طلبُ «تعديل» إلى Opus** (§4.hb ٣.١) — داخل معاملة المُستدعي بعد قفل المريض ثمّ صفّ الخطّة. `return`: خطّةٌ منتظرة (والقِدَمُ بممنوعٍ الآن مسموح —
 * إعادةُ الكتابة تحت البوّابات علاجُه)، على معاينتها؛ `amend`: خطّةٌ معتمَدة بنسختها النافذة، على أحدث معاينةٍ حيّة. وظيفةٌ نشطةٌ واحدة للمريض.
 */
export async function enqueueReviseTx(tx: any, p: { plan: Record<string, any>; scope: ReviseScope; note: string; actor: Actor; baseVersion?: number | null;
  examId: number; staleness?: string | null;
  /** §4.hf — إذنُ الباب على **المعاينة التي تعمل عليها الوظيفة** (`examId`) — يُفحص في معاملة الوضع بعد قفل الخطّة. */
  aiUse: (tx: any, t: { patientId: number; examId: number }) => Promise<{ auth?: AiAuth; denial?: { status: number; error: string; code: string; extra: Record<string, unknown> } }> }): Promise<JobRecord> {
  const plan = p.plan;
  const patientId = Number(plan.patient_id);
  if (!agentEnabled()) throw new AgentJobError(503, "وكيلُ Bionic AI غيرُ مفعّل (لا مفتاحَ لخدمة Bionic AI)", "disabled");
  const note = String(p.note ?? "").trim();
  if (note.length < 3 || note.length > 4000) throw new AgentJobError(400, "اكتب ملاحظتَك لـ Bionic AI (ثلاثةُ أحرفٍ على الأقلّ)", "note_required");
  if (await patientTrashed(tx, patientId)) throw new AgentJobError(409, "المريضُ في السلّة", "patient_deleted");
  const active = await activeJobOfPatient(tx, patientId);
  if (active) throw new AgentJobError(409, "Bionic AI يعمل على خطّةٍ لهذا المريض الآن", "job_active");
  if (!(await branchOk(tx, Number(plan.branch_id)))) throw new AgentJobError(409, "فرعُ الخطّة لا يقدّم العلاجَ الطبيعي أو مغلقٌ مؤقتاً", "branch_unavailable");
  { const cap = await costCapBlock(Boolean(p.actor.isAdmin), tx); if (cap) throw new AgentJobError(409, cap.reason, cap.code); }
  if (p.scope === "return") {
    if (!isOpusAwaiting({ origin: plan.origin, status: plan.status })) throw new AgentJobError(409, "الخطّةُ ليست خطّةَ Bionic AI تنتظر الاعتماد", "not_awaiting");
    if (p.staleness && p.staleness !== "forbidden_now") throw new AgentJobError(409, `قدُمت الخطّة: ${JOB_ERROR_TEXTS[p.staleness] ?? p.staleness} — احذفها وأعد الكتابة`, "opus_plan_stale");
  }
  const exam = await loadExam(tx, p.examId);
  if (!exam || exam.cancelled) throw new AgentJobError(409, "لا معاينةَ علاجٍ طبيعيّ حيّة للمريض", "no_live_exam");
  const gate = await examAgentGate(exam.id, tx);
  if (!gate.allowed) throw new AgentJobError(409, gate.reason, "gate_closed");
  //  تقريرُ وكيل كروم (D2) — التعديلُ (`amend`) بنمط الخطّة وبروتوكولها المقفولين: «خارج المكتبة» أو بروتوكولُ شدّةٍ عالية يلزمه مدخلاتُ الشدّة
  //  من المعاينة (حاصراتُ بيتا والرجفانُ والوزن) — تُطلب عند الطلب بأسماء خاناتها، لا بعد تشغيلٍ مدفوعٍ ينتهي إليها.
  if (p.scope === "amend") {
    const ool = Boolean(plan.out_of_library);
    const code = !ool && plan.protocol_id ? (rows(await tx.execute(sql`SELECT code FROM physio_protocols WHERE id = ${Number(plan.protocol_id)}`))[0]?.code ?? null) : null;
    const missing = intensityInputsIssue(readStoredAssessment(exam.assessment), { protocolCode: code == null ? null : String(code), outOfLibrary: ool });
    if (missing) throw new AgentJobError(409, missing.reasonAr, "exam_confirmation_needed", { fields: missing.keys, examId: exam.id });
  }
  const access = await p.aiUse(tx, { patientId, examId: exam.id });
  if (!access.auth) throw new AgentJobError(access.denial!.status, access.denial!.error, access.denial!.code, access.denial!.extra);
  const ins = rows(await tx.execute(sql`
    INSERT INTO physio_agent_jobs (patient_id, exam_id, branch_id, kind, trigger, exam_fingerprint, max_failures, requested_by, requested_by_name,
      plan_id, revise_scope, revise_note, base_version, base_job_id)
    VALUES (${patientId}, ${exam.id}, ${Number(plan.branch_id)}, 'revise', ${REVISE_TRIGGER[p.scope]}, ${fingerprintOf(exam)}, ${JOB_MAX_FAILURES},
      ${p.actor.userId}, ${p.actor.name}, ${Number(plan.id)}, ${p.scope}, ${note}, ${p.scope === "amend" ? p.baseVersion ?? null : null},
      ${p.scope === "return" ? plan.agent_job_id ?? null : null})
    RETURNING *`))[0];
  await stampAuthTx(tx, Number(ins.id), access.auth);
  const job = jobOf({ ...ins, ai_auth_user_id: access.auth.userId, ai_auth_request_id: access.auth.requestId });
  await audit(tx, job.id, "enqueue_revise", p.actor, job.branchId, { scope: p.scope, planId: Number(plan.id), baseVersion: job.baseVersion, noteLength: note.length,
    examId: exam.id }, note);
  return job;
}

/** **خطّةُ Opus المنتظرة تقدُم** حين تتغيّر معاينتُها أو تُلغى أو يُدمج المريض — فلا تُعتمد (`opus_plan_stale`). */
export async function markStaleOpusPlansTx(tx: any, p: { patientId: number; examId?: number | null; exceptExamId?: number | null; reason: string; actor?: Actor }): Promise<number> {
  const r = rows(await tx.execute(sql`UPDATE physio_plans SET opus_stale_reason = ${p.reason}, updated_at = now()
     WHERE patient_id = ${p.patientId} AND origin = 'opus' AND status IN ('draft','pending','returned') AND opus_stale_reason IS NULL
       ${p.examId ? sql`AND source_exam_id = ${p.examId}` : sql``} ${p.exceptExamId ? sql`AND (source_exam_id IS NULL OR source_exam_id <> ${p.exceptExamId})` : sql``}
     RETURNING id, branch_id, source_exam_id`));
  //  متى قدُمت ولماذا — فـ٤٠٩ `opus_plan_stale` عند المعتمِد له أثرٌ في السجلّ.
  for (const x of r) {
    await logAudit({ entityType: "physio_plan", entityId: Number(x.id), action: "opus_stale", userId: p.actor?.userId ?? null, userName: p.actor?.name ?? "Bionic AI",
      branchId: x.branch_id == null ? null : Number(x.branch_id), newValues: { reason: p.reason, examId: x.source_exam_id ?? null },
      notes: `قدُمت خطّةُ Bionic AI المنتظرة: ${JOB_ERROR_TEXTS[p.reason] ?? p.reason}`, tx });
  }
  return r.length;
}

/** مَن يُسأل: كاتبُ المعاينة ومَن طلب الوظيفة — ومَن يكتب معاينةَ العلاج الطبيعي في فرعها. */
async function examinerOf(ex: any, examId: number, draftId: number | null = null): Promise<{ id: number | null; name: string }> {
  //  §4.he — كاتبُ المسوّدة هو فاحصُها (لا معاينةَ بعد).
  const r = draftId ? rows(await ex.execute(sql`SELECT author_id AS doctor_id, author_name AS doctor_name FROM physio_exam_drafts WHERE id = ${draftId}`))[0]
    : rows(await ex.execute(sql`SELECT doctor_id, doctor_name FROM medical_exams WHERE id = ${examId}`))[0];
  return { id: r?.doctor_id == null ? null : Number(r.doctor_id), name: String(r?.doctor_name ?? "") };
}
async function patientLabel(ex: any, patientId: number, branchId: number): Promise<string> {
  const r = rows(await ex.execute(sql`SELECT p.name, p.patient_code, b.name AS branch FROM patients p LEFT JOIN branches b ON b.id = ${branchId} WHERE p.id = ${patientId}`))[0];
  return `${r?.name ?? `#${patientId}`}${r?.patient_code ? ` (${r.patient_code})` : ""}${r?.branch ? ` — ${r.branch}` : ""}`;
}
export async function physioWritersOfBranch(ex: any, branchId: number): Promise<number[]> {
  const r = rows(await ex.execute(sql`SELECT id FROM system_users u WHERE COALESCE(u.is_active, true)
     AND (u.branch_id = ${branchId} OR COALESCE(u.branch_ids, '[]'::jsonb) @> ${JSON.stringify([branchId])}::jsonb)
     AND (u.role = 'physio_specialist' OR COALESCE(u.extra_roles, '[]'::jsonb) ? 'physio_specialist'
          OR ((u.role = 'doctor' OR COALESCE(u.can_write_medical_exam, false)) AND COALESCE(u.medical_specialties, '[]'::jsonb) ? 'physiotherapy'))`));
  return r.map((x) => Number(x.id));
}

/** **تنبيهُ الفاحص** (`physio_opus_questions`) — كاتبُ المعاينة وطالبُ الوظيفة وكاتبو معاينة العلاج الطبيعي في فرعها. */
export async function notifyExaminerTx(tx: any, job: JobRecord, line: string): Promise<number[]> {
  const examiner = await examinerOf(tx, job.examId, job.draftId);
  //  §4.he — وظيفةُ المسوّدة لكاتبها ومَن طلبها وحدهما، والرابطُ يفتح الاستمارةَ نفسَها (`?exam-draft=1`).
  const targets = Array.from(new Set([examiner.id, job.requestedBy, ...(job.draftId ? [] : await physioWritersOfBranch(tx, job.branchId))].filter((x): x is number => x != null)));
  if (targets.length) {
    await enqueueStaffEvent(tx, { event: "physio_opus_questions", targetUserIds: targets,
      text: `${line}: ${await patientLabel(tx, job.patientId, job.branchId)}`, linkPath: job.draftId ? `/patients/${job.patientId}?exam-draft=1` : `/patients/${job.patientId}` });
  }
  return targets;
}
/** **تنبيهُ المعتمِدين** (`physio_opus_plan_ready`). */
export async function notifyApproversTx(tx: any, job: JobRecord, line: string, linkPath: string): Promise<void> {
  await enqueueStaffEvent(tx, { event: "physio_opus_plan_ready", text: `${line}: ${await patientLabel(tx, job.patientId, job.branchId)}`, linkPath });
}
/** إشارةُ التطبيق الحيّة بعد الالتزام — للجميع ولكاتب المعاينة وطالب الوظيفة. */
export async function signalJob(job: Pick<JobRecord, "examId" | "requestedBy"> & { draftId?: number | null }): Promise<void> {
  notifyChange(null, { topics: ["physio", "patients", "medical"] });
  const examiner = await examinerOf(db, job.examId, job.draftId ?? null);
  Array.from(new Set([examiner.id, job.requestedBy])).forEach((u) => { if (u) notifyUser(u, "opus"); });
}

/** **أجوبةُ الأسئلة** (§4.ha ٤.٥) — والوظيفةُ تعود للطابور بالأجوبة وميزانيةِ إخفاقٍ جديدة؛ والبوّابةُ تُفحص في المعاملة. */
export const EXAM_CHANGED_SINCE_QUESTIONS_TEXT = "عُدّلت المعاينةُ بعد أن سأل Bionic AI — أُعيد التشغيلُ على المعاينة الجديدة، وستصلك أسئلتُه عليها إن احتاج";
export async function answerQuestions(jobId: number, raw: unknown, actor: Actor, mayAnswer: (j: JobRecord) => Promise<boolean>,
  aiUse: (tx: any, t: { patientId: number; draftId?: number | null; examId?: number | null }, resume: JobRecord) => Promise<{ status: number; error: string; code: string; extra: Record<string, unknown> } | null>): Promise<JobRecord> {
  let staleEnqueued: JobRecord | null | undefined;
  const job = await db.transaction(async (tx) => {
    const j0 = await getJob(jobId, tx);
    if (!j0) throw new AgentJobError(404, "الوظيفةُ غير موجودة", "job_not_found");
    await lockPatientAgent(tx, j0.patientId);
    const j = jobOf(rows(await tx.execute(sql`SELECT * FROM physio_agent_jobs WHERE id = ${jobId} FOR UPDATE`))[0]);
    if (!(await mayAnswer(j))) throw new AgentJobError(403, "يجيب كاتبُ معاينة العلاج الطبيعي في فرع المريض أو المعتمِد", "not_answerer");
    //  §4.hf — الجوابُ يستأنف نداءَ النموذج: المسؤولُ أو حاملُ المفتاح أو اعتمادُ المسؤول لهدف الوظيفة نفسِه (مسوّدتها أو معاينتها).
    //  وطالبُ اعتمادها يكمل بإذن الوظيفة نفسِها (`resume`) — فالاعتمادُ المستعمَل لا يحتاج طلباً ثانياً لجوابٍ على أسئلتها.
    { const denial = await aiUse(tx, { patientId: j.patientId, draftId: j.draftId, examId: j.draftId ? null : j.examId }, j);
      if (denial) throw new AgentJobError(denial.status, denial.error, denial.code, denial.extra); }
    //  §4.he — أسئلةُ وظيفة المسوّدة تُجاب في الاستمارة نفسِها («أكمل — أرسل لـ Bionic AI»)، لا من هنا.
    if (j.draftId) throw new AgentJobError(409, "أجب في استمارة المعاينة نفسِها ثمّ اضغط «أكمل — أرسل لـ Bionic AI»", "draft_job");
    if (j.status !== "needs_answers") throw new AgentJobError(409, "لا أسئلةَ مفتوحة على هذه الوظيفة", "no_open_questions");
    //  §4.hd (المراجعة) — **المعاينةُ ما زالت التي سُئل عليها؟** تعديلٌ مباشر التزم قبل أن يصل خطّافُه (`onExamRevised` بعد الردّ) لا يُكتب فوقه جوابٌ
    //  ولا تُمحى بصمتُه — تُلغى الوظيفةُ هنا (`exam_changed`) وتُصالَح في المعاملة نفسِها، والردُّ ٤٠٩ فيُعاد تحميلُ اللوح.
    const examNow = await loadExam(tx, j.examId);
    if (!examNow || fingerprintOf(examNow) !== j.examFingerprint) {
      await cancelActiveJobsTx(tx, { patientId: j.patientId, examId: j.examId, reason: "exam_changed", actor });
      await markStaleOpusPlansTx(tx, { patientId: j.patientId, examId: j.examId, reason: "exam_changed", actor });
      await (await import("./versions")).markProposalsStaleTx(tx, { patientIds: [j.patientId], examId: j.examId, reason: "exam_changed", actor });
      staleEnqueued = (await (await import("./reconcile")).reconcilePatientJobs(tx, j.patientId, actor, "exam_revised")).enqueued;
      return (await getJob(jobId, tx))!;
    }
    const v = validateAnswers(j.questions, raw);
    if (!v.ok) {
      throw new AgentJobError(400, v.error, v.code === "answer_fields_missing" ? "answer_incomplete_fields" : v.code, v.missing ? { missing: v.missing } : {});
    }
    const gate = await examAgentGate(j.examId, tx);
    if (!gate.allowed) throw new AgentJobError(409, gate.reason, "gate_closed");
    const roundNo = j.questionRounds + 1;
    //  §4.hd — **الأجوبةُ عن خانات المعاينة تُكتب فيها** نسخةً جديدة في هذه المعاملة، وبصمةُ الوظيفة تتبعها فتكمل الوظيفةُ التي سألت.
    let written: Awaited<ReturnType<typeof writeAnswersToExamTx>> | null = null;
    let fp: string | null = null;
    if (v.examPatch || v.examUnknown.length) {
      const cp = j.checkpoint ?? {};
      //  الاستئنافُ بعد الأسئلة يبدأ من الكاتب (`questionCheckpoint`) — فلا خطّةَ مقبولة تُبنى على المعاينة قبل الجواب.
      if (cp.accepted || cp.acceptedGated || cp.stage || (Array.isArray(cp.drafts) && cp.drafts.length)) {
        throw new AgentJobError(409, "حالُ الوظيفة لا يسمح بكتابة الجواب في المعاينة — أعد تحميل الصفحة", "job_state_invalid");
      }
      if ((await newestAgentExamId(tx, j.patientId)) !== j.examId) throw new AgentJobError(409, "وُقّعت بعدها معاينةٌ أحدث", "not_newest");
      const examRow = rows(await tx.execute(sql`SELECT doctor_id, branch_id FROM medical_exams WHERE id = ${j.examId}`))[0];
      const examBranch = examRow?.branch_id == null ? j.branchId : Number(examRow.branch_id);
      const mayWrite = actor.userId != null && (Number(examRow?.doctor_id) === actor.userId
        || (await physioWritersOfBranch(tx, examBranch)).includes(actor.userId));
      try {
        written = await writeAnswersToExamTx(tx, { examId: j.examId, patch: v.examPatch ?? {}, unknown: v.examUnknown, actor, jobId, round: roundNo, mayWrite,
          askedKeys: j.questions.flatMap((q) => q.examFields ?? []) });
      } catch (e) {
        if (e instanceof ExamAnswerError) throw new AgentJobError(e.status, e.message, e.code, e.extra);
        throw e;
      }
      for (const a of v.answers) if (a.fields) a.examVersion = written.examVersion;
      await markStaleOpusPlansTx(tx, { patientId: j.patientId, examId: j.examId, reason: "exam_changed", actor });
      await (await import("./versions")).markProposalsStaleTx(tx, { patientIds: [j.patientId], examId: j.examId, reason: "exam_changed", actor });
      const reloaded = await loadExam(tx, j.examId);
      fp = reloaded ? fingerprintOf(reloaded) : null;
    }
    const round: QaRound = { round: roundNo, at: new Date().toISOString(), byName: actor.name, answers: v.answers,
      ...(written ? { examVersion: written.examVersion } : {}) };
    const up = rows(await tx.execute(sql`UPDATE physio_agent_jobs SET qa = qa || ${JSON.stringify([round])}::jsonb, question_rounds = question_rounds + 1,
        questions = '[]'::jsonb, status = 'queued', stage = NULL, failures = 0, run_after = now(), updated_at = now()
        ${fp ? sql`, exam_fingerprint = ${fp}` : sql``}
      WHERE id = ${jobId} RETURNING *`))[0];
    await audit(tx, jobId, "answer", actor, j.branchId, { round: round.round, answers: v.answers.map((a) => ({ id: a.id, length: a.answer.length })),
      ...(written ? { examVersion: written.examVersion, examFields: written.keys, fingerprintChanged: fp !== j.examFingerprint } : {}) },
      `أُجيبت أسئلةُ Bionic AI (الجولة ${round.round} من ${MAX_QUESTION_ROUNDS})${written ? ` — وكُتبت في المعاينة (النسخة ${written.examVersion})` : ""}`);
    if (written) {
      //  البوّابةُ بعد الكتابة — **علامةُ مجموعةٍ أُجيبت «نعم» في الجواب** (§4.hd، المراجعة) تغلقها: تُلغى الوظيفةُ بسببٍ من النظام (`gate_closed`)
      //  ويرسلها الفاحصُ للاعتماد كأيّ علامةٍ حمراء.
      const g2 = await examAgentGate(j.examId, tx);
      if (!g2.allowed) {
        await cancelActiveJobsTx(tx, { patientId: j.patientId, examId: j.examId, reason: "gate_closed", actor });
        return (await getJob(jobId, tx))!;
      }
    }
    return jobOf(up);
  });
  await signalJob(job);
  if (staleEnqueued !== undefined) {
    if (staleEnqueued) { (await import("./reconcile")).nudgeWorkerNow(); await signalJob(staleEnqueued); }
    throw new AgentJobError(409, EXAM_CHANGED_SINCE_QUESTIONS_TEXT, "exam_changed");
  }
  return job;
}

/** **«إلغاء»** بيد مجيبٍ أو معتمِد. */
export async function cancelJob(jobId: number, actor: Actor, mayCancel: (j: JobRecord) => Promise<boolean>, isApprover = false): Promise<JobRecord> {
  const job = await db.transaction(async (tx) => {
    const j0 = await getJob(jobId, tx);
    if (!j0) throw new AgentJobError(404, "الوظيفةُ غير موجودة", "job_not_found");
    await lockPatientAgent(tx, j0.patientId);
    const j = jobOf(rows(await tx.execute(sql`SELECT * FROM physio_agent_jobs WHERE id = ${jobId} FOR UPDATE`))[0]);
    //  §4.hb — وظيفةُ «تعديل» طلبُ معتمِد: يلغيها معتمِدٌ وحده.
    if (j.kind === "revise" && !isApprover) throw new AgentJobError(403, "يلغي طلبَ التعديل المسؤولُ أو المشرفُ العام", "revise_cancel_approver_only");
    //  المراجعة — التجربةُ (C6) للمسؤول: يبدؤها ويلغيها هو وحده.
    if (j.kind === "eval" && !actor.isAdmin) throw new AgentJobError(403, "يلغي التجربةَ المسؤولُ وحده", "eval_cancel_admin_only");
    if (!(await mayCancel(j))) throw new AgentJobError(403, "يلغيها كاتبُ معاينة العلاج الطبيعي في فرع المريض أو المعتمِد", "not_answerer");
    if (!isActiveJobStatus(j.status)) throw new AgentJobError(409, "الوظيفةُ منتهية", "job_finished");
    //  المراجعة — الوظيفةُ التي ضُغط زرُّها وحدها (والتجربةُ منها — كانت تُستثنى فيعود ٢٠٠ ولا شيء أُلغي).
    await cancelActiveJobsTx(tx, { patientId: j.patientId, jobId: j.id, reason: "cancelled_by_user", actor });
    return (await getJob(jobId, tx))!;
  });
  await signalJob(job);
  return job;
}
