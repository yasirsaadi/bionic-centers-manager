// **مسوّدةُ معاينة العلاج الطبيعي — وBionic AI داخل الاستمارة** (ترحيل ٢٠٢، §4.he — طلبُ المالك ٢٠٢٦-١١-٢٩).
//
//  • ما يكتبه الأخصائيُّ يُحفظ تلقائياً في مسوّدة (`physio_exam_drafts`) — **مسوّدةٌ مفتوحةٌ واحدة لكلّ مريض**: يخرج ويعود فيجدها كما تركها،
//    وزميلُه يكملها. والتوقيعُ يبقى بابَه القائم (`POST /api/medical/patients/:id/exams`) ومعه `draftId` و`draftVersion` — والمسوّدةُ تُغلق
//    **في معاملة التوقيع نفسِها** (`signDraftTx`): نسخةٌ تغيّرت بين آخر ما رآه وتوقيعه ⟵ ٤٠٩ ولا معاينة.
//  • «اطلب من Bionic AI» وظيفةٌ على **لقطةٍ** من المسوّدة (`subject_snapshot`)، وبصمتُها بصمةُ اللقطة (`contentFingerprint`) — فالحفظُ التلقائيّ
//    لا يغيّر ما يكتب عليه، ولا تُتبنّى خطّتُه إلّا لمعاينةٍ وُقّعت بالمحتوى نفسِه. وأسئلتُه عن الخانات تُجاب **في الاستمارة نفسِها** (لا محرّرَ ثانٍ
//    للقيمة نفسِها)، ثمّ «أكمل — أرسل لـ Bionic AI» (`continueDraftJob`) بلقطةٍ جديدة.
//  • التوقيعُ بعد أن كتب: **يُتبنّى ما كتبه بلا نداءٍ للنموذج** (`draft_adopted` — نقطةُ استئنافٍ عند الحفظ، والبوّاباتُ النهائية على المعاينة الموقّعة)،
//    أو يكمل إن كان يعمل والمحتوى نفسُه، أو يُعاد على المعاينة إن تغيّر.
//  • **تحديثُ المالك ٢٠٢٦-١١-٢٩**: الاستمارةُ تُفتح عاديةً كما كانت، **ولا وظيفةَ إلّا بالزرّ** «استعن بـ Bionic AI للمعاينة والخطّة» (`enqueueDraftJob`)
//    — لكاتب معاينة العلاج الطبيعي في نطاق المريض والمعتمِد والمسؤول. والمعاينةُ تُختم `aiAssisted` من وظائف مسوّدتها (`draftHasAgentJob`).
//  ترتيبُ الأقفال الواحد: القفلُ الاستشاريّ للمريض ⟵ صفُّ المسوّدة ⟵ صفوفُ الوظائف. والحفظُ التلقائيّ يقفل صفَّ المسوّدة وحده (لا وظيفةَ يمسّها).
import { sql } from "drizzle-orm";
import { db } from "../db";
import { logAudit } from "../accounting/ledger";
import {
  activeJobOfPatient, AgentJobError, cancelActiveJobsTx, enqueueTx, getJob, hasActivePlan, jobOf, lockPatientAgent, notifyApproversTx, notifyExaminerTx, signalJob,
  type Actor, type EnqueueResult, type JobRecord,
} from "../physio_agent/store";
import { AgentStop, agentEnabled } from "../physio_agent/model";
import { costCapBlock } from "../physio_agent/cost";
import { contentFingerprint } from "../physio_agent/fingerprint";
import { loadExam, subjectFromSnapshot } from "../physio_agent/context";
import { draftAgentGate } from "../physio_exam_reviews/store";
import { draftSubjectOf } from "../medical/physio_assessment_input";
import { bareRef, countPdfPages, sniffAttachment, draftAttachments, insertDraftAttachmentTx, relinkDraftAttachmentsTx, removeDraftAttachmentTx } from "../physio_exam_attachments/store";
import { convertedName, normalizeAttachmentUpload } from "../physio_exam_attachments/normalize";
import { checkNewAttachment, isAttachmentKind } from "@shared/physio_exam_attachments";
import { physioOfferingBranchIds } from "../physio_plans/store";
import { EXAM_UNKNOWN_VALUE, examUnknownSet, examV2Missing, examV2MissingLabel, isExamV2, redFlagUnknownBlocksPlan, redFlagsUnknownOf } from "@shared/physio_exam_v2";
import { lapsePendingAiAccessTx, type AiResume, type AiTarget, type AiUseResult } from "../physio_ai_access/store";
import { stampAuthTx, type AiAuth } from "../physio_ai_access/auth";

/** §4.hf — **حارسُ استعمال Bionic AI** (`aiUseAuthTx` بجلسة السائل): يمرّره البابُ، ويُنادى في معاملة الوضع بعد قفل المريض وصفّ المسوّدة،
 *  ويعيد الإذنَ الذي يُختم على الوظيفة (والتتمّةُ — «أكمل» — بإذن وظيفتها: `resume`). */
export type AiUseCheck = (tx: any, target: AiTarget, resume?: AiResume | null) => Promise<AiUseResult>;
async function assertAiUse(tx: any, aiUse: AiUseCheck, d: DraftRecord, resume: JobRecord | null = null): Promise<AiAuth> {
  const r = await aiUse(tx, { patientId: d.patientId, draftId: d.id }, resume
    ? { patientId: resume.patientId, draftId: resume.draftId, examId: null, aiAuthUserId: resume.aiAuthUserId, aiAuthRequestId: resume.aiAuthRequestId } : null);
  if (r.denial) throw new DraftError(r.denial.status, r.denial.error, r.denial.code, r.denial.extra);
  return r.auth!;
}
import { JOB_ERROR_TEXTS, JOB_MAX_FAILURES, MAX_QUESTION_ROUNDS, validateAnswers, type QaRound } from "@shared/physio_agent";

const rows = (r: any): Record<string, any>[] => (r?.rows ?? []) as Record<string, any>[];

/** حدُّ حجم المسوّدة — الاستمارةُ كاملةً أقلُّ من عُشره بكثير. */
export const DRAFT_MAX_BYTES = 256 * 1024;
/** خطّةُ المسوّدة تُتبنّى خلال هذه المدّة من كتابتها وحدها — بعدها يُكتب من جديد على المعاينة (البروتوكولُ والأجهزةُ تتغيّر). */
export const ADOPT_MAX_AGE_HOURS = 24;

export class DraftError extends Error {
  constructor(public status: number, message: string, public code: string, public extra: Record<string, unknown> = {}) { super(message); }
}

/** طلبُ المالك ٢٠٢٦-١٢-٠٤ — **`draft_incomplete` يحمل مفاتيحَ الناقص** بقاعدة البوّابة نفسِها (`examV2Missing` في `agentGateFor`): الاستمارةُ تعلّمها بالأحمر
 *  وتنزل إلى أوّلها. كانت رسالةً وحدها فلا يعرف الفاحصُ أين النقص. */
function incompleteExtra(subject: { assessment: unknown; diagnosis: unknown }): Record<string, unknown> {
  if (!isExamV2(subject.assessment)) return {};
  const missing = examV2Missing(subject.assessment, subject.diagnosis);
  const group = subject.assessment.core?.group;
  return { missing, missingLabels: missing.map((k) => examV2MissingLabel(k, group)) };
}

/** §4.iv — العلاماتُ «لم تُفحص» التي تمنع الخطّة — مفاتيحُها لتُعلَّم في الاستمارة. */
function unknownFlagsExtra(subject: { assessment: unknown }): Record<string, unknown> {
  const missing = redFlagsUnknownOf(subject.assessment).filter(redFlagUnknownBlocksPlan).map((q) => `redFlags.${q.key}`);
  return missing.length ? { missing } : {};
}

export interface DraftRecord {
  id: number; patientId: number; branchId: number | null; examRequestId: number | null; authorId: number | null; authorName: string;
  payload: Record<string, any>; version: number; status: "open" | "signed" | "discarded"; signedExamId: number | null;
  closedAt: Date | null; closedByName: string | null; closeReason: string | null; createdAt: Date; updatedAt: Date;
}
export function draftOf(r: Record<string, any>): DraftRecord {
  return {
    id: Number(r.id), patientId: Number(r.patient_id), branchId: r.branch_id == null ? null : Number(r.branch_id),
    examRequestId: r.exam_request_id == null ? null : Number(r.exam_request_id), authorId: r.author_id == null ? null : Number(r.author_id),
    authorName: String(r.author_name ?? ""), payload: r.payload ?? {}, version: Number(r.version),
    status: r.status, signedExamId: r.signed_exam_id == null ? null : Number(r.signed_exam_id), closedAt: r.closed_at ?? null,
    closedByName: r.closed_by_name ?? null, closeReason: r.close_reason ?? null, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
/** ما يُعرض من المسوّدة — والمحتوى لمن يعمل عليها. */
export function draftView(d: DraftRecord) {
  return { id: d.id, patientId: d.patientId, branchId: d.branchId, examRequestId: d.examRequestId, authorId: d.authorId, authorName: d.authorName,
    payload: d.payload, version: d.version, status: d.status, signedExamId: d.signedExamId, closeReason: d.closeReason,
    createdAt: d.createdAt, updatedAt: d.updatedAt };
}

export async function getDraft(id: number, ex: any = db, lock = false): Promise<DraftRecord | null> {
  const r = rows(await ex.execute(lock ? sql`SELECT * FROM physio_exam_drafts WHERE id = ${id} FOR UPDATE` : sql`SELECT * FROM physio_exam_drafts WHERE id = ${id}`))[0];
  return r ? draftOf(r) : null;
}
export async function openDraftOfPatient(patientId: number, ex: any = db): Promise<DraftRecord | null> {
  const r = rows(await ex.execute(sql`SELECT * FROM physio_exam_drafts WHERE patient_id = ${patientId} AND status = 'open'`))[0];
  return r ? draftOf(r) : null;
}
/**
 * **كاتبُ المعاينة من مسوّدتها** (§4.hf التكملة — واقعةُ أمير سداد صباح): مَن بدأ المسوّدةَ التي وُقّعت منها المعاينة، وقد يكون غيرَ مَن ضغط
 * «حفظ وتوقيع» (المسؤولُ يوقّع ما كتبته الأخصائيّة). معاينةٌ بلا مسوّدةٍ وُقّعت فيها ⟵ لا شيء (القاعدةُ القديمة وحدها).
 */
export async function draftAuthorsOfExams(examIds: readonly number[], ex: any = db): Promise<Map<number, { id: number; name: string }>> {
  const out = new Map<number, { id: number; name: string }>();
  const ids = Array.from(new Set(examIds.filter((n) => Number.isInteger(n))));
  if (!ids.length) return out;
  const rs = rows(await ex.execute(sql`SELECT DISTINCT ON (signed_exam_id) signed_exam_id, author_id, author_name FROM physio_exam_drafts
    WHERE status = 'signed' AND author_id IS NOT NULL AND signed_exam_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})
    ORDER BY signed_exam_id, id DESC`));
  for (const r of rs) out.set(Number(r.signed_exam_id), { id: Number(r.author_id), name: String(r.author_name ?? "") });
  return out;
}
/** **طُلب Bionic AI في هذه المسوّدة؟** — وظيفةٌ ما عليها (أيّاً كانت نهايتُها): وسمُ المعاينة التي تُوقَّع منها «بمساعدة Bionic AI». */
export async function draftHasAgentJob(draftId: number, ex: any = db): Promise<boolean> {
  return rows(await ex.execute(sql`SELECT 1 FROM physio_agent_jobs WHERE draft_id = ${draftId} LIMIT 1`)).length > 0;
}
export async function latestJobOfDraft(draftId: number, ex: any = db, lock = false): Promise<JobRecord | null> {
  const q = sql`SELECT * FROM physio_agent_jobs WHERE draft_id = ${draftId} ORDER BY id DESC LIMIT 1`;
  const r = rows(await ex.execute(lock ? sql`${q} FOR UPDATE` : q))[0];
  return r ? jobOf(r) : null;
}

const audit = (tx: any, draftId: number, action: string, actor: Actor, branchId: number | null, newValues: unknown, notes: string) =>
  logAudit({ entityType: "physio_exam_draft", entityId: draftId, action, userId: actor.userId, userName: actor.name, branchId, newValues, notes,
    ipAddress: actor.ip ?? null, userAgent: actor.userAgent ?? null, tx });

/**
 * **فرعُ المسوّدة = فرعُ المعاينة التي ستُوقَّع منها** — القاعدةُ نفسُها في باب التوقيع لمعاينة علاجٍ طبيعيّ بلا جهاز: فرعُ قسم العلاج الطبيعي
 * ثمّ فرعُ التسجيل (`examOperationBranch` ⟵ `findCaseFor` ⟵ `patient.branchId`). فيكتب Bionic AI بأجهزة الفرع الذي ستُعتمد فيه الخطّة.
 */
export async function draftBranchOf(ex: any, patientId: number): Promise<number | null> {
  const r = rows(await ex.execute(sql`SELECT COALESCE(
      (SELECT pc.branch_id FROM patient_cases pc WHERE pc.patient_id = p.id AND pc.case_type = 'physiotherapy' LIMIT 1), p.branch_id) AS b
    FROM patients p WHERE p.id = ${patientId}`))[0];
  return r?.b == null ? null : Number(r.b);
}

function checkPayload(payload: unknown): Record<string, any> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new DraftError(400, "محتوى المسوّدة غير صالح", "payload_invalid");
  if (Buffer.byteLength(JSON.stringify(payload), "utf8") > DRAFT_MAX_BYTES) throw new DraftError(413, "المسوّدةُ أكبر من المسموح", "draft_too_large");
  return payload as Record<string, any>;
}
const closedError = (d: DraftRecord) => new DraftError(409, d.status === "signed" ? "وُقّعت هذه المعاينة — افتحها من ملفّ المريض" : "أُغلقت هذه المسوّدة",
  "draft_closed", { status: d.status, signedExamId: d.signedExamId });
const versionError = (d: DraftRecord) => new DraftError(409, "عُدّلت المعاينة من جهازٍ آخر — أعد تحميلها", "draft_version_changed",
  { currentVersion: d.version, draft: draftView(d) });

/** **إنشاءُ المسوّدة** (أوّلُ تعديلٍ في الاستمارة) — تحت قفل المريض؛ ومسوّدةٌ مفتوحةٌ له ⟵ ٤٠٩ `draft_exists` بها فتكملها الشاشة. */
export async function createDraft(p: { patientId: number; examRequestId?: unknown; payload?: unknown; actor: Actor }): Promise<DraftRecord> {
  const payload = checkPayload(p.payload ?? {});
  const reqId = Number(p.examRequestId);
  const examRequestId = Number.isInteger(reqId) && reqId > 0 ? reqId : null;
  const author = String(p.actor.name ?? "").trim() || "أخصائي";
  try {
    return await db.transaction(async (tx) => {
      await lockPatientAgent(tx, p.patientId);
      const pt = rows(await tx.execute(sql`SELECT id, deleted_at FROM patients WHERE id = ${p.patientId}`))[0];
      if (!pt) throw new DraftError(404, "المريض غير موجود", "patient_missing");
      if (pt.deleted_at) throw new DraftError(409, "المريضُ في السلّة", "patient_deleted");
      const existing = await openDraftOfPatient(p.patientId, tx);
      if (existing) throw new DraftError(409, `للمريض معاينةٌ لم تُوقَّع بدأها ${existing.authorName}`, "draft_exists", { draft: draftView(existing) });
      if (examRequestId) {
        const rq = rows(await tx.execute(sql`SELECT patient_id FROM medical_review_requests WHERE id = ${examRequestId}`))[0];
        if (!rq || Number(rq.patient_id) !== p.patientId) throw new DraftError(400, "طلبُ المعاينة لا يخصّ هذا المريض", "exam_request_invalid");
      }
      const branchId = await draftBranchOf(tx, p.patientId);
      const ins = rows(await tx.execute(sql`INSERT INTO physio_exam_drafts (patient_id, branch_id, exam_request_id, author_id, author_name, payload)
        VALUES (${p.patientId}, ${branchId}, ${examRequestId}, ${p.actor.userId}, ${author}, ${JSON.stringify(payload)}::jsonb) RETURNING *`))[0];
      const d = draftOf(ins);
      await audit(tx, d.id, "create", p.actor, branchId, { patientId: p.patientId, examRequestId }, `بدأ ${author} معاينةَ علاجٍ طبيعيّ (مسوّدة)`);
      return d;
    });
  } catch (e: any) {
    //  سباقُ إنشاءين معاً: الفهرسُ يحكم، والخاسرُ يُعطى مسوّدةَ الفائز.
    if (e?.code === "23505" && String(e?.constraint ?? "") === "uq_ped_open_patient") {
      const existing = await openDraftOfPatient(p.patientId);
      throw new DraftError(409, "للمريض معاينةٌ لم تُوقَّع", "draft_exists", existing ? { draft: draftView(existing) } : {});
    }
    throw e;
  }
}

/**
 * **الحفظُ التلقائيّ** (`baseVersion` إلزاميّ) — صفُّ المسوّدة وحده، ولا يُعاد المحتوى في الردّ: الشاشةُ لا تستبدل حالَها بما حفظه الخادم.
 */
export async function saveDraft(id: number, body: { baseVersion?: unknown; payload?: unknown }, actor: Actor,
  mayEdit: (d: DraftRecord) => Promise<boolean>): Promise<DraftRecord> {
  const base = Number(body.baseVersion);
  if (!Number.isInteger(base) || base < 1) throw new DraftError(400, "أعد تحميل الاستمارة (رقمُ النسخة مفقود)", "base_version_required");
  const payload = body.payload === undefined ? null : checkPayload(body.payload);
  const pre = await getDraft(id);
  if (!pre) throw new DraftError(404, "المسوّدة غير موجودة", "draft_missing");
  if (!(await mayEdit(pre))) throw new DraftError(403, "يعمل على المسوّدة كاتبُ معاينة العلاج الطبيعي في فرع المريض أو المعتمِد", "draft_forbidden");
  void actor;
  return db.transaction(async (tx) => {
    const d = (await getDraft(id, tx, true))!;
    if (d.status !== "open") throw closedError(d);
    if (d.version !== base) throw versionError(d);
    return draftOf(rows(await tx.execute(sql`UPDATE physio_exam_drafts SET version = version + 1, updated_at = now()
        ${payload ? sql`, payload = ${JSON.stringify(payload)}::jsonb` : sql``}
      WHERE id = ${id} RETURNING *`))[0]);
  });
}

/** **«تجاهلها وابدأ من جديد»** — كاتبُها أو المعتمِد؛ ووظيفتُها تُلغى. */
export async function discardDraft(id: number, actor: Actor, mayDiscard: (d: DraftRecord) => Promise<boolean>, reason?: unknown): Promise<DraftRecord> {
  const pre = await getDraft(id);
  if (!pre) throw new DraftError(404, "المسوّدة غير موجودة", "draft_missing");
  if (!(await mayDiscard(pre))) throw new DraftError(403, "يتجاهلها كاتبُها أو المسؤولُ أو المشرفُ العام", "draft_discard_forbidden");
  const why = typeof reason === "string" ? reason.trim().slice(0, 500) : "";
  const out = await db.transaction(async (tx) => {
    await lockPatientAgent(tx, pre.patientId);
    const d = (await getDraft(id, tx, true))!;
    if (d.status !== "open") throw closedError(d);
    const up = draftOf(rows(await tx.execute(sql`UPDATE physio_exam_drafts SET status = 'discarded', close_reason = 'discarded', closed_at = now(),
        closed_by = ${actor.userId}, closed_by_name = ${actor.name}, version = version + 1, updated_at = now() WHERE id = ${id} RETURNING *`))[0]);
    await cancelActiveJobsTx(tx, { patientId: d.patientId, draftId: d.id, reason: "draft_discarded", actor });
    await lapsePendingAiAccessTx(tx, { draftId: d.id }, "draft_discarded");
    await audit(tx, d.id, "discard", actor, d.branchId, { reason: why || null }, `تُجوهلت مسوّدةُ المعاينة${why ? `: ${why}` : ""}`);
    return up;
  });
  await signalJob({ examId: 0, requestedBy: pre.authorId, draftId: pre.id });
  return out;
}

/**
 * **إغلاقُ ما صار قديماً** — داخل معاملة المُستدعي: توقيعُ معاينة علاجٍ طبيعيّ من غير هذه المسوّدة (`draft_superseded`)، وإلغاءُ طلب المعاينة
 * أو إرجاعُه (`draft_closed`)، والسلّةُ والدمج. فوظيفةُ مسوّدةٍ تُركت لا تحجز «وظيفةً نشطةً واحدة للمريض»، والمعاينةُ التالية بعد أشهر لا تفتح مسوّدةً قديمة.
 * الأقفالُ: صفُّ المسوّدة ثمّ الوظيفة (والمُستدعي أخذ ما قبلهما بترتيبه).
 */
export async function closeOpenDraftsTx(tx: any, patientId: number, reason: "draft_superseded" | "draft_closed" | "patient_deleted" | "patient_merged", actor: Actor,
  opts: { exceptDraftId?: number | null } = {}): Promise<number[]> {
  const list = rows(await tx.execute(sql`SELECT * FROM physio_exam_drafts WHERE patient_id = ${patientId} AND status = 'open'
      ${opts.exceptDraftId ? sql`AND id <> ${opts.exceptDraftId}` : sql``} FOR UPDATE`)).map(draftOf);
  for (const d of list) {
    await tx.execute(sql`UPDATE physio_exam_drafts SET status = 'discarded', close_reason = ${reason}, closed_at = now(), closed_by = ${actor.userId},
        closed_by_name = ${actor.name}, version = version + 1, updated_at = now() WHERE id = ${d.id}`);
    await cancelActiveJobsTx(tx, { patientId, draftId: d.id, reason: reason === "patient_deleted" || reason === "patient_merged" ? reason : reason, actor, hard: reason === "patient_merged" });
    await lapsePendingAiAccessTx(tx, { draftId: d.id }, reason);
    await audit(tx, d.id, "close", actor, d.branchId, { reason }, `أُغلقت مسوّدةُ المعاينة: ${JOB_ERROR_TEXTS[reason] ?? reason}`);
  }
  return list.map((d) => d.id);
}

async function branchOffersPhysio(ex: any, branchId: number | null): Promise<boolean> {
  if (!branchId) return false;
  if (!(await physioOfferingBranchIds()).has(branchId)) return false;
  const r = rows(await ex.execute(sql`SELECT temporarily_closed FROM branches WHERE id = ${branchId}`))[0];
  return Boolean(r) && !r.temporarily_closed;
}
export const DRAFT_GATE_RED_FLAG_TEXT = "في المعاينة علامةٌ حمراء — وقّعها وأرسلها للاعتماد؛ وبعد الاعتماد اطلب الخطّةَ من Bionic AI من بطاقة المعاينة";

/** بوّابةُ وظيفة المسوّدة على لقطتها — لـ`buildGateContext` والحفظ. */
export async function draftJobGate(ex: any, job: JobRecord): Promise<{ allowed: boolean; code: string; reason: string }> {
  const s = subjectFromSnapshot(job);
  return draftAgentGate(ex, job.patientId, { assessment: s.assessment, diagnosis: s.diagnosis });
}
/**
 * **هل تعمل وظيفةُ المسوّدة؟** (`assertRunnable`) — المريضُ حيّ، والمسوّدةُ لم تُتجاهل وما زالت «بالمساعد»، والبوّابةُ على اللقطة مفتوحة، ولا خطّةَ قائمة؛
 * **ووُقّعت؟** فبمحتوى اللقطة نفسِه وإلّا `exam_changed`. ولا مقارنةَ بالمسوّدة المفتوحة الحيّة: الوظيفةُ على لقطتها، والشاشةُ تقول «تغيّرت بعده».
 */
export async function draftJobBlocker(ex: any, job: JobRecord): Promise<string | null> {
  const p = rows(await ex.execute(sql`SELECT deleted_at FROM patients WHERE id = ${job.patientId}`))[0];
  if (!p || p.deleted_at) return "patient_deleted";
  const d = await getDraft(job.draftId!, ex);
  if (!d || d.status === "discarded") return "draft_discarded";
  if (d.status === "signed") {
    const exam = d.signedExamId ? await loadExam(ex, d.signedExamId) : null;
    if (!exam || exam.cancelled) return "exam_cancelled";
    if (contentFingerprint(exam) !== job.examFingerprint) return "exam_changed";
  }
  if (!(await draftJobGate(ex, job)).allowed) return "gate_closed";
  if (await hasActivePlan(ex, job.patientId)) return "has_active_plan";
  return null;
}

/** **«اطلب من Bionic AI»** في الاستمارة — على النسخة التي يراها الفاحص (`baseVersion`)، بلقطتها. */
export async function enqueueDraftJob(draftId: number, baseVersion: unknown, actor: Actor, mayEdit: (d: DraftRecord) => Promise<boolean>,
  aiUse: AiUseCheck): Promise<JobRecord> {
  const base = Number(baseVersion);
  if (!Number.isInteger(base) || base < 1) throw new DraftError(400, "أعد تحميل الاستمارة (رقمُ النسخة مفقود)", "base_version_required");
  const pre = await getDraft(draftId);
  if (!pre) throw new DraftError(404, "المسوّدة غير موجودة", "draft_missing");
  if (!(await mayEdit(pre))) throw new DraftError(403, "يطلبه كاتبُ معاينة العلاج الطبيعي في فرع المريض أو المعتمِد", "draft_forbidden");
  if (!agentEnabled()) throw new DraftError(503, "وكيلُ Bionic AI غيرُ مفعّل (لا مفتاحَ لخدمة Bionic AI)", "disabled");
  const job = await db.transaction(async (tx) => {
    await lockPatientAgent(tx, pre.patientId);
    const d = (await getDraft(draftId, tx, true))!;
    if (d.status !== "open") throw closedError(d);
    if (d.version !== base) throw versionError(d);
    const pt = rows(await tx.execute(sql`SELECT deleted_at FROM patients WHERE id = ${d.patientId}`))[0];
    if (!pt || pt.deleted_at) throw new DraftError(409, "المريضُ في السلّة", "patient_deleted");
    //  §4.hf — المسؤولُ أو حاملُ المفتاح أو اعتمادُ المسؤول لهذه المسوّدة — وإلّا ٤٠٣ قبل أيّ نداءٍ للنموذج.
    const auth = await assertAiUse(tx, aiUse, d);
    const subject = await draftSubjectFull(tx, d);
    if (!subject.diagnosis) throw new DraftError(400, "اكتب التشخيص أوّلاً", "draft_needs_diagnosis");
    //  §4.hf — الاستمارةُ بلا قسم Bionic AI (الإصدارُ الأوّل) لا يكتب عليها: يفتح الفاحصُ القسمَ فتصير الثالثةَ بورقة سلامتها.
    if (!isExamV2(subject.assessment)) throw new DraftError(400, "افتح قسم Bionic AI في الاستمارة وأكمل ورقةَ السلامة أوّلاً", "not_v2");
    const gate = await draftAgentGate(tx, d.patientId, subject);
    if (!gate.allowed) {
      if (gate.code === "incomplete") throw new DraftError(400, `أكمل قبل Bionic AI: ${gate.reason}`, "draft_incomplete", incompleteExtra(subject));
      //  §4.iv — الطارئةُ ⟵ نصُّ الإحالة (لا «أكمل ٢٤ جواباً»)، والعلامةُ التي لم تُفحص ⟵ تُعلَّم في الاستمارة لتُفحص.
      throw new DraftError(409, gate.code === "red_flag_unreviewed" ? DRAFT_GATE_RED_FLAG_TEXT : gate.reason, gate.code === "red_flag_emergency" ? "red_flag_emergency" : "gate_closed",
        gate.code === "red_flag_unknown" ? unknownFlagsExtra(subject) : {});
    }
    const active = await activeJobOfPatient(tx, d.patientId);
    if (active) throw new DraftError(409, "Bionic AI يعمل على خطّةٍ لهذا المريض الآن", "job_active", { jobId: active.id });
    //  §4.he (C5) — الحدُّ الشهريّ: لغير المسؤول.
    { const cap = await costCapBlock(Boolean(actor.isAdmin), tx); if (cap) throw new DraftError(409, cap.reason, cap.code); }
    if (await hasActivePlan(tx, d.patientId)) throw new DraftError(409, "للمريض خطّةٌ قائمة معتمَدة — يعدّلها المعتمِدُ من صفحة الخطّة", "has_active_plan");
    const branchId = d.branchId ?? (await draftBranchOf(tx, d.patientId));
    if (!(await branchOffersPhysio(tx, branchId))) throw new DraftError(409, "فرعُ المعاينة لا يقدّم العلاجَ الطبيعي أو مغلقٌ مؤقتاً", "branch_unavailable");
    const ins = rows(await tx.execute(sql`
      INSERT INTO physio_agent_jobs (patient_id, exam_id, draft_id, subject_snapshot, branch_id, trigger, exam_fingerprint, max_failures, requested_by, requested_by_name)
      VALUES (${d.patientId}, NULL, ${d.id}, ${JSON.stringify(subject)}::jsonb, ${branchId}, 'draft', ${contentFingerprint(subject)}, ${JOB_MAX_FAILURES},
        ${actor.userId}, ${actor.name}) RETURNING *`))[0];
    //  §4.hf — الإذنُ يُختم على الوظيفة، واعتمادُ المسؤول يُعلَّم مستعمَلاً في المعاملة نفسِها.
    await stampAuthTx(tx, Number(ins.id), auth);
    const j = jobOf({ ...ins, ai_auth_user_id: auth.userId, ai_auth_request_id: auth.requestId });
    await logAudit({ entityType: "physio_agent_job", entityId: j.id, action: "enqueue", userId: actor.userId, userName: actor.name, branchId,
      newValues: { draftId: d.id, patientId: d.patientId, trigger: "draft", draftVersion: d.version }, notes: `طُلب Bionic AI من استمارة المعاينة (المسوّدة #${d.id})`,
      ipAddress: actor.ip ?? null, userAgent: actor.userAgent ?? null, tx });
    return j;
  });
  (await import("../physio_agent/reconcile")).nudgeWorkerNow();
  await signalJob(job);
  return job;
}

/**
 * **«أكمل — أرسل لـ Bionic AI»** بعد أسئلته — الخاناتُ المسؤولُ عنها أُجيبت **في الاستمارة** (تُقرأ من المسوّدة على `baseVersion`)، والأسئلةُ النصّية
 * أجوبتُها هنا (`answers`: `[{ id, answer }]`). الناقصُ ⟵ ٤٠٠ بأسمائه. والوظيفةُ تعود للطابور **بلقطةٍ جديدة** وبصمتِها.
 */
export async function continueDraftJob(draftId: number, body: { baseVersion?: unknown; answers?: unknown }, actor: Actor,
  mayEdit: (d: DraftRecord) => Promise<boolean>, aiUse: AiUseCheck): Promise<JobRecord> {
  const base = Number(body.baseVersion);
  if (!Number.isInteger(base) || base < 1) throw new DraftError(400, "أعد تحميل الاستمارة (رقمُ النسخة مفقود)", "base_version_required");
  const pre = await getDraft(draftId);
  if (!pre) throw new DraftError(404, "المسوّدة غير موجودة", "draft_missing");
  if (!(await mayEdit(pre))) throw new DraftError(403, "يجيب كاتبُ معاينة العلاج الطبيعي في فرع المريض أو المعتمِد", "draft_forbidden");
  const text = new Map<string, string>();
  for (const a of Array.isArray(body.answers) ? body.answers : []) {
    if (a && typeof a === "object" && typeof (a as any).id === "string") text.set((a as any).id, typeof (a as any).answer === "string" ? (a as any).answer : "");
  }
  const job = await db.transaction(async (tx) => {
    await lockPatientAgent(tx, pre.patientId);
    const d = (await getDraft(draftId, tx, true))!;
    if (d.status !== "open") throw closedError(d);
    if (d.version !== base) throw versionError(d);
    const j = await latestJobOfDraft(d.id, tx, true);
    //  التتمّةُ بإذن الوظيفة نفسِها لطالب اعتمادها — أو مباشرٌ، أو اعتمادٌ جديد (والحارسُ قبل حال الوظيفة كما كان).
    await assertAiUse(tx, aiUse, d, j && j.status === "needs_answers" ? j : null);
    if (!j || j.status !== "needs_answers") throw new DraftError(409, "لا أسئلةَ مفتوحة من Bionic AI على هذه المعاينة", "no_open_questions");
    const subject = await draftSubjectFull(tx, d);
    const a = (subject.assessment ?? {}) as Record<string, any>;
    const valueOf = (key: string) => { const [part, k] = key.split("."); return part === "core" ? a.core?.[k] : part === "module" ? a.module?.[k] : a.redFlags?.[k]; };
    //  تقريرُ وكيل المتصفّح — ما علّمه الفاحصُ في الاستمارة «غير معروف / لم يُقَس» (`unknownFields`) جوابٌ تامّ لخانته.
    const unk = examUnknownSet(subject.assessment);
    const raw = j.questions.map((q) => ({ id: q.id, answer: text.get(q.id) ?? "",
      ...(q.examFields?.length ? { fields: Object.fromEntries([...q.examFields, "core.group"].map((k) => [k, unk.has(k) ? EXAM_UNKNOWN_VALUE : valueOf(k) ?? null])) } : {}) }));
    const v = validateAnswers(j.questions, raw);
    if (!v.ok) {
      const group = a.core?.group;
      throw new DraftError(400, v.code === "answer_fields_missing" ? "أكمل في الاستمارة ما سأل عنه Bionic AI" : v.error,
        v.code === "answer_fields_missing" ? "answer_incomplete_fields" : v.code,
        v.missing ? { missing: v.missing, missingLabels: v.missing.map((k) => examV2MissingLabel(k, group)) } : {});
    }
    const gate = await draftAgentGate(tx, d.patientId, subject);
    if (!gate.allowed) {
      if (gate.code === "incomplete") throw new DraftError(400, `أكمل قبل Bionic AI: ${gate.reason}`, "draft_incomplete", incompleteExtra(subject));
      //  علامةٌ حمراء «نعم» أُجيبت في الاستمارة: تُلغى الوظيفة (سببٌ من النظام) ويوقّع الفاحصُ ويرسلها للاعتماد.
      await cancelActiveJobsTx(tx, { patientId: d.patientId, draftId: d.id, reason: "gate_closed", actor });
      return (await getJob(j.id, tx))!;
    }
    const round: QaRound = { round: j.questionRounds + 1, at: new Date().toISOString(), byName: actor.name, answers: v.answers };
    const up = jobOf(rows(await tx.execute(sql`UPDATE physio_agent_jobs SET qa = qa || ${JSON.stringify([round])}::jsonb, question_rounds = question_rounds + 1,
        questions = '[]'::jsonb, status = 'queued', stage = NULL, failures = 0, run_after = now(), updated_at = now(),
        subject_snapshot = ${JSON.stringify(subject)}::jsonb, exam_fingerprint = ${contentFingerprint(subject)}
      WHERE id = ${j.id} RETURNING *`))[0]);
    await logAudit({ entityType: "physio_agent_job", entityId: j.id, action: "answer", userId: actor.userId, userName: actor.name, branchId: j.branchId,
      newValues: { round: round.round, draftId: d.id, draftVersion: d.version, fields: v.examPatch ? Object.keys(v.examPatch) : [],
        answers: v.answers.map((x) => ({ id: x.id, length: x.answer.length })) },
      notes: `أكمل الفاحصُ أسئلةَ Bionic AI في الاستمارة (الجولة ${round.round} من ${MAX_QUESTION_ROUNDS})`, ipAddress: actor.ip ?? null, userAgent: actor.userAgent ?? null, tx });
    return up;
  });
  (await import("../physio_agent/reconcile")).nudgeWorkerNow();
  await signalJob(job);
  return job;
}

/**
 * **اقتراحُ وظيفة المسوّدة** (نهايةُ `runJob`) — لا صفَّ خطّة: الوظيفةُ تنجح وتحمل اقتراحَها (`result.proposal`). ووُقّعت المسوّدةُ في الأثناء؟
 * يُتبنّى الآن على معاينتها (`adoptTx`). الأقفال: المريضُ ⟵ المسوّدة ⟵ الوظيفة (ملكيّةُ العامل).
 */
export async function finishDraftProposal(job: JobRecord, me: string, accepted: unknown, acceptedGated: unknown, result: Record<string, any>): Promise<void> {
  let adopted: JobRecord | null = null;
  await db.transaction(async (tx) => {
    await lockPatientAgent(tx, job.patientId);
    const d = await getDraft(job.draftId!, tx, true);
    const cur = rows(await tx.execute(sql`SELECT * FROM physio_agent_jobs WHERE id = ${job.id} FOR UPDATE`))[0];
    if (!cur || cur.status !== "running" || cur.locked_by !== me) throw new AgentStop("lost");
    if (cur.cancel_requested) throw new AgentStop("cancel");
    const proposal = { accepted, acceptedGated, fingerprint: job.examFingerprint, at: new Date().toISOString() };
    const done = jobOf(rows(await tx.execute(sql`UPDATE physio_agent_jobs SET status = 'succeeded', error_code = NULL, error = NULL, error_detail = NULL,
        result = ${JSON.stringify({ ...result, proposal })}::jsonb, finished_at = now(), locked_by = NULL, locked_at = NULL, stage = 'saving', updated_at = now()
      WHERE id = ${job.id} RETURNING *`))[0]);
    await logAudit({ entityType: "physio_agent_job", entityId: job.id, action: "succeeded", userName: "Bionic AI", branchId: job.branchId,
      newValues: { draftId: job.draftId, proposal: true }, notes: "اقترح Bionic AI خطّةً في استمارة المعاينة", tx });
    if (d?.status === "signed" && d.signedExamId) {
      const r = await adoptTx(tx, done, d.signedExamId);
      if ("job" in r) adopted = r.job;
    } else if (d?.status === "open") {
      await notifyExaminerTx(tx, done, "🤖 اقترح Bionic AI خطّةً في المعاينة التي تكتبها — راجعها ثمّ وقّع");
    }
  });
  await signalJob(job);
  if (adopted) { (await import("../physio_agent/reconcile")).nudgeWorkerNow(); await signalJob(adopted); }
}

/**
 * **التبنّي** — وظيفةٌ على المعاينة الموقّعة تبدأ من نقطة الحفظ (`draft_adopted`)، **بشرط**: محتوى المعاينة هو اللقطةُ نفسُها، والاقتراحُ أحدثُ من
 * ٢٤ ساعة، والبروتوكولُ لم يُعدَّل بعده (المراجعُ حكم على بروتوكولٍ بعينه). وإلّا ⟵ `stale_proposal` فيُكتب من جديد على المعاينة.
 */
export async function adoptTx(tx: any, j: JobRecord, examId: number): Promise<EnqueueResult> {
  const pr = j.result?.proposal;
  if (j.status !== "succeeded" || !pr?.accepted) return { skipped: "no_proposal", reason: "لا اقتراحَ من Bionic AI" };
  const exam = await loadExam(tx, examId);
  if (!exam || contentFingerprint(exam) !== j.examFingerprint) return { skipped: "stale_proposal", reason: "تغيّرت المعاينةُ بعد أن كتب Bionic AI" };
  const at = Date.parse(String(pr.at ?? ""));
  if (!Number.isFinite(at) || Date.now() - at > ADOPT_MAX_AGE_HOURS * 3600_000) return { skipped: "stale_proposal", reason: "اقتراحُ Bionic AI أقدمُ من يوم" };
  const protocolId = Number(pr.acceptedGated?.protocolId ?? pr.accepted?.protocolId);
  if (Number.isInteger(protocolId) && protocolId > 0) {
    const p = rows(await tx.execute(sql`SELECT updated_at FROM physio_protocols WHERE id = ${protocolId}`))[0];
    if (!p || (p.updated_at && new Date(p.updated_at).getTime() > at)) return { skipped: "stale_proposal", reason: "عُدّل البروتوكولُ بعد أن كتب Bionic AI" };
  }
  return enqueueTx(tx, { examId, trigger: "draft_adopted", actor: { userId: j.requestedBy, name: j.requestedByName }, seed: { fromJob: j } });
}

export class DraftSignError extends Error {
  constructor(public status: number, message: string, public code: string, public extra: Record<string, unknown> = {}) { super(message); }
}
//  `none` (تحديثُ المالك): لم يُطلب Bionic AI في الاستمارة — لا وظيفة.
/** ما يردّ وظيفةَ «يكتب الآن» فيقول التوقيعُ «لم يبدأ» بنصّه: الحدُّ الشهريّ وحدُّ المنصّة والرصيد. */
export type SignAgentOutcome = "adopted" | "continuing" | "queued" | "none" | "decided" | "skipped";
/** قراراتٌ في المعاينة نفسِها — على المحتوى نفسِه لا تُعاد بكلفتها بعد التوقيع. */
const DECIDED_CODES = new Set(["agent_declined", "exam_confirmation_needed", "gates_blocking", "empty_plan", "unresolved_critical"]);

/** سطرُ المعتمِدين لقرار وظيفة المسوّدة بعد التوقيع — بنصّ العامل لوظيفة المعاينة حرفاً (`finishRun`)؛ وتأكيدُ الخانات لا يُرسَل لهم (كالعامل). */
export function decidedApproverLine(j: Pick<JobRecord, "status" | "errorCode" | "result">): string | null {
  if (j.status === "needs_exam_revision") return "⚠️ لم يكتب Bionic AI خطّة: وجد ما لم تسجّله المعاينة";
  if (j.status !== "failed") return null;
  if (j.errorCode === "agent_declined") return `⚠️ لم يكتب Bionic AI خطّة (${String(j.result?.decline?.reasonAr ?? "").slice(0, 200)})`;
  if (j.errorCode === "unresolved_critical" || j.errorCode === "empty_plan" || j.errorCode === "gates_blocking") return `⚠️ لم يكتب Bionic AI خطّة: ${JOB_ERROR_TEXTS[j.errorCode]}`;
  return null;
}

/**
 * **التوقيعُ من المسوّدة** — داخل معاملة `createExam` بعد إدراج المعاينة (والقفلُ الاستشاريّ أوّلُ ما فيها): النسخةُ التي رآها الفاحصُ (`draftVersion`)
 * وإلّا ٤٠٩ **ولا معاينة**؛ ثمّ المسوّدةُ «وُقّعت»، ثمّ مصيرُ وظيفتها:
 *   اقترح على المحتوى نفسِه ⟵ يُتبنّى (`adopted`) · يعمل والمحتوى نفسُه ⟵ يكمل ثمّ يُتبنّى (`continuing`) · يعمل والمحتوى تغيّر أو ينتظر أجوبة ⟵ يُلغى
 *   ويُكتب على المعاينة (`queued` — تتمّةُ الطلب الصريح) · قرّر على المحتوى نفسِه ⟵ لا يُعاد (`decided`) · لم يُطلب Bionic AI ⟵ لا وظيفة (`none`).
 */
export async function signDraftTx(tx: any, p: { draftId: number; draftVersion: number; patientId: number; examId: number; actor: Actor }):
  Promise<{ agent: SignAgentOutcome; reason?: string; code?: string; job?: JobRecord | null; reconciled?: boolean }> {
  const d = await getDraft(p.draftId, tx, true);
  if (!d || d.patientId !== p.patientId) throw new DraftSignError(400, "المسوّدةُ لا تخصّ هذا المريض", "draft_invalid");
  if (d.status !== "open") throw new DraftSignError(409, d.status === "signed" ? "وُقّعت هذه المعاينة من قبل" : "أُغلقت هذه المسوّدة", "draft_closed",
    { status: d.status, signedExamId: d.signedExamId });
  if (d.version !== p.draftVersion) throw new DraftSignError(409, "عُدّلت المعاينة من جهازٍ آخر — راجعها ثمّ وقّع", "draft_version_changed", { currentVersion: d.version });
  await tx.execute(sql`UPDATE physio_exam_drafts SET status = 'signed', signed_exam_id = ${p.examId}, close_reason = 'signed', closed_at = now(),
      closed_by = ${p.actor.userId}, closed_by_name = ${p.actor.name}, version = version + 1, updated_at = now() WHERE id = ${d.id}`);
  //  §4.im — **مرفقاتُ المسوّدة تصير مرفقاتِ المعاينة** قبل أن تُقارَن بصمتُها بلقطة الوظيفة (فالاقتراحُ على المحتوى نفسِه يُتبنّى).
  await relinkDraftAttachmentsTx(tx, d.id, p.examId);
  //  §4.hf — **توقيعٌ بلا Bionic AI** (الإصدارُ الأوّل) ⟵ طلبُ الاعتماد المعلَّق على المسوّدة يسقط؛ والثالثةُ تُبقيه فيتبع المعاينة (`signed_exam_id`).
  {
    const signed = rows(await tx.execute(sql`SELECT assessment FROM medical_exams WHERE id = ${p.examId}`))[0];
    if (!isExamV2(signed?.assessment)) await lapsePendingAiAccessTx(tx, { draftId: d.id }, "signed_without_ai");
  }
  const out = await (async (): Promise<{ agent: SignAgentOutcome; reason?: string; job?: JobRecord | null }> => {
    const j = await latestJobOfDraft(d.id, tx, true);
    if (!j) return { agent: "none" };
    const exam = await loadExam(tx, p.examId);
    const same = Boolean(exam) && contentFingerprint(exam!) === j.examFingerprint;
    if (j.status === "succeeded") {
      if (!same) return { agent: "queued" };
      const r = await adoptTx(tx, j, p.examId);
      if ("job" in r) return { agent: "adopted", job: r.job };
      return r.skipped === "stale_proposal" || r.skipped === "no_proposal" ? { agent: "queued", reason: r.reason } : { agent: "skipped", reason: r.reason };
    }
    if (j.status === "queued" || j.status === "running") {
      if (same) return { agent: "continuing", job: j };
      await cancelActiveJobsTx(tx, { patientId: d.patientId, draftId: d.id, reason: "exam_changed", actor: p.actor });
      return { agent: "queued" };
    }
    if (j.status === "needs_answers") {
      await cancelActiveJobsTx(tx, { patientId: d.patientId, draftId: d.id, reason: "draft_signed", actor: p.actor });
      return { agent: "queued" };
    }
    if (same && (j.status === "needs_exam_revision" || (j.status === "failed" && DECIDED_CODES.has(String(j.errorCode ?? ""))))) {
      //  المراجعة — ما أوقف فيه المسوّدةَ صار قرارَ معاينةٍ موقّعة: يُقال للمعتمِدين كما يُقال لوظيفة المعاينة (العاملُ لم ينبّههم والمعاينةُ لم تكن)،
      //  ويبقى ظاهراً على بطاقتها ولوحها (`latestJobsOfExams` يقرأ وظيفةَ المسوّدة الموقّعة).
      const line = decidedApproverLine(j);
      if (line) await notifyApproversTx(tx, j, line, `/patients/${d.patientId}`);
      return { agent: "decided", reason: j.error ?? undefined, job: j };
    }
    return { agent: "queued" };
  })();
  //  **مراجعةُ Codex على #782 — «يكتب الآن» تُوضع وظيفتُها في معاملة التوقيع نفسِها، بصفة الموقِّع** (`p.actor.isAdmin`): كانت مصالحةً بعد الردّ
  //  بلا علَم المسؤول، فإذا بلغ الشهرُ الحدَّ تخطّاها الطابورُ بصمت — والمسؤولُ مُعفى، والردُّ قال «يكتب الآن». فالآن: وُضعت ⟵ الوظيفةُ في الردّ؛
  //  ردّها الحدُّ ⟵ «لم يبدأ» بنصّه (`skipped` · `cost_cap`) لا «يكتب الآن». ونقطةُ حفظٍ (`savepoint`): فشلُ المصالحة لا يُسقط التوقيع —
  //  تعود إلى ما كانت (بعد الالتزام، وبعلَم المسؤول) ويصلح العاملُ ما يضيع.
  const final: { agent: SignAgentOutcome; reason?: string; code?: string; job?: JobRecord | null; reconciled?: boolean } = { ...out };
  if (out.agent === "queued" || out.agent === "none") {
    try {
      const { reconcilePatientJobs } = await import("../physio_agent/reconcile");
      const r = await tx.transaction((sp: any) => reconcilePatientJobs(sp, p.patientId, p.actor, "exam_signed"));
      final.reconciled = true;
      final.job = r.enqueued;
      //  ومنعُ المنصّة (§4.he التكملة ٢) كالحدّ إن ردّها يوماً — لا «يكتب الآن» بلا وظيفة (والتوقيعُ بيد إنسان يمرّ منه اليوم: `humanSign`).
      //  الفحصُ الشامل (٢٠٢٦-١٢-٠١) — **وكلُّ تخطٍّ آخر كذلك** (بانتظار اعتماد العلامة الحمراء، الإذنُ أُطفئ، خطّةٌ تنتظر، ألغاه المستخدم…): كان «يكتب الآن» ولا وظيفة.
      if (out.agent === "queued" && !r.enqueued && r.skipped) Object.assign(final, { agent: "skipped", reason: r.skipped.reason, code: r.skipped.code });
    } catch (e) {
      console.error("[physio-drafts] reconcile on sign failed (falls back after commit):", e);
    }
  }
  await audit(tx, d.id, "sign", p.actor, d.branchId, { examId: p.examId, agent: final.agent, jobId: final.job?.id ?? null },
    `وُقّعت المعاينة #${p.examId} من المسوّدة #${d.id} (Bionic AI: ${final.agent})`);
  return final;
}

/** **ملخّصُ الاقتراح** للاستمارة — للقراءة: البروتوكولُ والجلساتُ والأجهزةُ وما حذفته البوّابات، بلا نصٍّ حرّ. */
export function proposalSummary(j: JobRecord | null): Record<string, any> | null {
  const pr = j?.status === "succeeded" ? j.result?.proposal : null;
  if (!pr?.acceptedGated && !pr?.accepted) return null;
  const g = (pr.acceptedGated ?? pr.accepted) as Record<string, any>;
  return {
    mode: g.mode ?? null, protocolId: g.protocolId ?? null, totalSessions: g.totalSessions ?? null, sessionsPerWeek: g.sessionsPerWeek ?? null,
    phases: (Array.isArray(g.phases) ? g.phases : []).map((ph: any) => ({ nameAr: ph?.nameAr ?? null, sessionFrom: ph?.sessionFrom ?? null, sessionTo: ph?.sessionTo ?? null })),
    devices: (Array.isArray(g.devices) ? g.devices : []).map((x: any) => ({ deviceCode: x?.deviceCode ?? null, use: x?.use ?? null })),
    removed: (Array.isArray(g.removed) ? g.removed : []).map((x: any) => ({ target: x?.target ?? x?.deviceCode ?? null, reasonAr: x?.reasonAr ?? null, by: x?.by ?? null })),
    fingerprint: pr.fingerprint ?? null, at: pr.at ?? null,
  };
}
/** «تغيّرت المعاينة بعد أن بدأ Bionic AI» — لقطةُ الوظيفة غيرُ المسوّدة الحيّة (ومرفقاتُها — §4.im). */
export async function draftStale(d: DraftRecord, j: JobRecord | null, ex: any = db): Promise<boolean> {
  if (!j || !j.draftId) return false;
  return contentFingerprint(await draftSubjectFull(ex, d)) !== j.examFingerprint;
}
/**
 * **لقطةُ المسوّدة كما يقرؤها Bionic AI** — الاستمارةُ (`draftSubjectOf`) **ومرفقاتُها القائمة** مراجعَ بلا بايتات (§4.im). المفتاحُ يغيب حين لا مرفق،
 * فلقطاتُ المسوّدات بلا مرفقاتٍ وبصماتُها كما كانت.
 */
export async function draftSubjectFull(ex: any, d: DraftRecord) {
  const base = draftSubjectOf(d.payload);
  const att = (await draftAttachments(ex, d.id)).map(bareRef);
  return att.length ? { ...base, attachments: att } : base;
}

// ══ §4.im — **مرفقاتُ المسوّدة لـ Bionic AI** (تقريرٌ أو رنينٌ أو أشعّة) ═══════════════════════════════════════════════════════════════════
//  مَن يعمل على المسوّدة (`mayEdit`) وهي مفتوحة، **ولا وظيفةَ نشطةَ للمريض** (ما يقرؤه Bionic AI الآن لا يتغيّر تحته). القفلُ بترتيب الوظيفة نفسِه:
//  قفلُ المريض الاستشاريّ ثمّ صفُّ المسوّدة. وإضافةُ مرفقٍ أو حذفُه يغيّر لقطةَ المسوّدة وبصمتَها — فوظيفةٌ انتهت تُرى «على النسخة السابقة».
async function attachmentGuardTx(tx: any, draftId: number): Promise<DraftRecord> {
  const d = (await getDraft(draftId, tx, true))!;
  if (d.status !== "open") throw closedError(d);
  const pt = rows(await tx.execute(sql`SELECT deleted_at FROM patients WHERE id = ${d.patientId}`))[0];
  if (!pt || pt.deleted_at) throw new DraftError(409, "المريضُ في السلّة", "patient_deleted");
  //  «ينتظر أجوبتك» ليس عملاً: قد يكون سؤالُه عن الرنين نفسِه — والجوابُ يأخذ لقطةً جديدة بالمرفقات (`continueDraftJob`).
  const active = await activeJobOfPatient(tx, d.patientId);
  if (active && active.status !== "needs_answers") throw new DraftError(409, "Bionic AI يعمل الآن — أوقفه أو انتظر حتى ينتهي ثمّ غيّر المرفقات", "job_active", { jobId: active.id });
  return d;
}
export async function addDraftAttachment(draftId: number, file: { buffer: Buffer; mimetype: string; originalname: string }, kind: unknown, actor: Actor,
  mayEdit: (d: DraftRecord) => Promise<boolean>) {
  if (!isAttachmentKind(kind)) throw new DraftError(400, "اختر نوعَ المرفق (تقرير، رنين، أشعّة، …)", "attachment_kind");
  const pre = await getDraft(draftId);
  if (!pre) throw new DraftError(404, "المسوّدة غير موجودة", "draft_missing");
  if (!(await mayEdit(pre))) throw new DraftError(403, "يرفعه كاتبُ معاينة العلاج الطبيعي في فرع المريض أو المعتمِد", "draft_forbidden");
  //  §4.im (المراجعة) — **النوعُ من البايتات** لا من المتصفّح، والأبعادُ وعددُ الصفحات بقارئٍ حقيقيّ.
  //  ٢٠٢٦-١٢-١٢ — صورةُ الآيفون (HEIC) وكلُّ صيغةٍ معروفة تُحوَّل JPEG قبل الفحص، والصورةُ الكبيرة تُصغَّر (`normalizeAttachmentUpload`).
  const norm = await normalizeAttachmentUpload(file.buffer);
  file = { ...file, buffer: norm.buffer, originalname: norm.converted ? convertedName(file.originalname, norm.buffer) : file.originalname };
  const sniff = sniffAttachment(file.buffer);
  if (!sniff) throw new DraftError(400, "نوعُ الملفّ غيرُ مقبول — صورةٌ (JPEG أو PNG أو HEIC أو WebP …) أو PDF", "attachment_type");
  const pages = sniff.mime === "application/pdf" ? await countPdfPages(file.buffer) : null;
  return db.transaction(async (tx) => {
    await lockPatientAgent(tx, pre.patientId);
    const d = await attachmentGuardTx(tx, draftId);
    const existing = await draftAttachments(tx, d.id);
    const chk = checkNewAttachment({ mime: sniff.mime, sizeBytes: file.buffer.length, pages, width: sniff.width, height: sniff.height }, existing);
    if (!chk.ok) throw new DraftError(400, chk.error, chk.code);
    //  اسمُ الملفّ كما أرسله المتصفّح يصل بترميز latin1 — يُعاد UTF-8 (كمستندات المريض). ولا يُرسَل إلى Bionic AI.
    const fileName = Buffer.from(file.originalname || "مرفق", "latin1").toString("utf8");
    return insertDraftAttachmentTx(tx, { patientId: d.patientId, draftId: d.id, kind, mime: sniff.mime, content: file.buffer, pages, fileName,
      actor: { userId: actor.userId, name: actor.name } });
  });
}
export async function removeDraftAttachment(draftId: number, attachmentId: number, actor: Actor, mayEdit: (d: DraftRecord) => Promise<boolean>) {
  const pre = await getDraft(draftId);
  if (!pre) throw new DraftError(404, "المسوّدة غير موجودة", "draft_missing");
  if (!(await mayEdit(pre))) throw new DraftError(403, "يحذفه كاتبُ معاينة العلاج الطبيعي في فرع المريض أو المعتمِد", "draft_forbidden");
  return db.transaction(async (tx) => {
    await lockPatientAgent(tx, pre.patientId);
    const d = await attachmentGuardTx(tx, draftId);
    if (!(await removeDraftAttachmentTx(tx, { draftId: d.id, attachmentId, actorId: actor.userId }))) throw new DraftError(404, "المرفقُ غير موجود", "attachment_missing");
    return true;
  });
}
