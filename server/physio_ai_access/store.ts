// **«استعن بـ Bionic AI لكتابة الخطة العلاجية» — مَن يستعمله ومتى** (ترحيل ٢٠٤، §4.hf — قرارُ المالك ٢٠٢٦-١١-٢٩).
//
//  • **مباشرةً**: المسؤولُ العام، ومَن أشعل له المسؤولُ «استخدام Bionic AI بلا اعتماد» (`can_use_bionic_ai` ⟵ `permissions.canUseBionicAi`).
//  • **وغيرُهما** يطلب اعتمادَ المسؤول لهدفٍ بعينه — مسوّدةُ معاينة أو معاينةٌ موقّعة (`physio_ai_access_requests`) — **والاعتمادُ لهدفه وحده**
//    لا منحةٌ دائمة: لا يفتح مسوّدةً أخرى ولا مريضاً آخر. واعتمادُ المسوّدة يتبعها إلى معاينتها حين تُوقَّع (`signed_exam_id`).
//  • **والخادمُ يحكم في كلّ بابٍ يضع وظيفةً لـ Bionic AI أو يستأنفها** (`aiUseDenialTx` في معاملة الوضع بعد قفل المريض، والهدفُ من الصفّ المقفول
//    لا من جسم الطلب) — ومَن لا يحقّ له ⟵ ٤٠٣ `ai_approval_required` بنصٍّ عربيّ. وإخفاءُ الزرّ في الشاشة ليس أماناً.
//  • القرارُ للمسؤول العام **وللمشرف العام** (`approver` — `canApproveProtocols`، قرارُ المالك ٢٠٢٦-١٢-٠١ بجواب سليم «سليم يعتمد أيضاً»)،
//    ولا يقرّر أحدٌ طلبَه هو إلّا المسؤول. والحدُّ الشهريّ لتكلفة Bionic AI باقٍ كما هو. والمعلَّقُ يسقط (`lapsed`) حين يموت هدفُه: تجاهلُ المسوّدة، أو توقيعُها بلا
//    Bionic AI، أو السلّة، أو الدمج، أو إلغاءُ المعاينة (`lapsePendingAiAccessTx`).
//  ترتيبُ الأقفال: القفلُ الاستشاريّ للمريض (`lockPatientAgent`) ⟵ صفُّ المسوّدة ⟵ صفُّ الطلب.
import { sql } from "drizzle-orm";
import { db } from "../db";
import { logAudit } from "../accounting/ledger";
import { enqueueStaffEvent } from "../staff_telegram/outbox";
import { notifyChange, notifyUser } from "../live/updates";
import { lockPatientAgent } from "../physio_agent/store";
import { isExamV2 } from "@shared/physio_exam_v2";
import { readStoredAssessment } from "@shared/physio_initial_assessment";
import { newestAgentExamId } from "../physio_agent/context";
import { requestAuthorizesTx, type AiAuth } from "./auth";
export type { AiAuth } from "./auth";

const rows = (r: any): Record<string, any>[] => (r?.rows ?? []) as Record<string, any>[];

export type AiUseVerdict = "direct" | "approved" | "needs_approval" | "pending" | "rejected";
export interface AiTarget { patientId: number; draftId?: number | null; examId?: number | null }
export interface AiAccessActor { userId: number | null; name: string | null; isAdmin: boolean;
  /** يعتمد طلباتِ Bionic AI: المسؤولُ أو المشرفُ العام (`canApproveProtocols`) — §4.hf التكملة ٢. */
  approver?: boolean; ip?: string | null; userAgent?: string | null }
/** مَن يقرّر طلبَ استعمال Bionic AI ويرى قائمتَه — المسؤولُ العام والمشرفُ العام (قرارُ المالك ٢٠٢٦-١٢-٠١). */
export const AI_ACCESS_DECIDERS_TEXT = "المسؤول أو المشرف العام";
export interface AccessRequest {
  id: number; patientId: number; draftId: number | null; examId: number | null; branchId: number | null; requestedBy: number; requestedByName: string;
  requestedAt: Date; note: string | null; status: "pending" | "approved" | "rejected" | "withdrawn" | "lapsed"; decidedBy: number | null;
  decidedByName: string | null; decidedAt: Date | null; decisionNote: string | null; lapseReason: string | null; consumedAt: Date | null;
}
export const requestOf = (r: Record<string, any>): AccessRequest => ({
  id: Number(r.id), patientId: Number(r.patient_id), draftId: r.draft_id == null ? null : Number(r.draft_id), examId: r.exam_id == null ? null : Number(r.exam_id),
  branchId: r.branch_id == null ? null : Number(r.branch_id), requestedBy: Number(r.requested_by), requestedByName: String(r.requested_by_name ?? ""),
  requestedAt: r.requested_at, note: r.note ?? null, status: r.status, decidedBy: r.decided_by == null ? null : Number(r.decided_by),
  decidedByName: r.decided_by_name ?? null, decidedAt: r.decided_at ?? null, decisionNote: r.decision_note ?? null, lapseReason: r.lapse_reason ?? null,
  consumedAt: r.consumed_at ?? null,
});
/** ما يُعرض من الطلب لطالبه ولمن يعمل على المعاينة. */
export const requestView = (r: AccessRequest | null) => r ? {
  id: r.id, status: r.status, draftId: r.draftId, examId: r.examId, requestedAt: r.requestedAt, requestedByName: r.requestedByName, note: r.note,
  decidedByName: r.decidedByName, decidedAt: r.decidedAt, decisionNote: r.decisionNote, lapseReason: r.lapseReason,
} : null;

export class AiAccessError extends Error {
  constructor(public status: number, message: string, public code: string, public extra: Record<string, unknown> = {}) { super(message); }
}

/** **مباشرةً بلا اعتماد** — المسؤولُ العام، أو حاملُ «استخدام Bionic AI بلا اعتماد». الجلسةُ تُقرأ حيّاً من الصفّ في كلّ طلب (`applyFreshUser`). */
export function aiDirect(session: any): boolean {
  return Boolean(session?.isAdmin) || Boolean(session?.permissions?.canUseBionicAi);
}

export const AI_APPROVAL_TEXTS: Record<"needs_approval" | "pending" | "rejected", string> = {
  needs_approval: "استعمالُ Bionic AI لهذه المعاينة يحتاج اعتمادَ المسؤول أو المشرف العام — اضغط «اطلب الاعتماد»",
  pending: "طلبُك لاستعمال Bionic AI بانتظار اعتماد المسؤول أو المشرف العام",
  rejected: "رُفض طلبُ استعمال Bionic AI لهذه المعاينة — يمكنك أن تطلب ثانيةً",
};
export const SUGGEST_DIRECT_ONLY_TEXT = "«اقترح خطّة» يستعمل Bionic AI — للمسؤول ومَن فُعِّل له «استخدام Bionic AI بلا اعتماد»";

const targetWhere = (t: AiTarget) => {
  const draftId = t.draftId ?? null, examId = t.examId ?? null;
  return sql`r.patient_id = ${t.patientId} AND (
       ${draftId ? sql`r.draft_id = ${draftId}` : sql`false`}
       OR ${examId ? sql`r.exam_id = ${examId} OR r.draft_id IN (SELECT d.id FROM physio_exam_drafts d WHERE d.signed_exam_id = ${examId} AND d.patient_id = ${t.patientId})` : sql`false`})`;
};
/**
 * **طلباتُ هذا الهدف** — بالمريض نفسِه (من الصفّ المقفول) والهدفِ نفسِه: المسوّدةُ، أو المعاينةُ، أو مسوّدةٌ وُقّعت فصارت هذه المعاينة. الأحدثُ أوّلاً.
 * طلبٌ يحمل مريضاً غيرَ مريض الهدف لا يُقرأ أبداً.
 */
export async function requestsForTarget(ex: any, t: AiTarget): Promise<AccessRequest[]> {
  if (!(t.draftId ?? null) && !(t.examId ?? null)) return [];
  return rows(await ex.execute(sql`SELECT r.* FROM physio_ai_access_requests r WHERE ${targetWhere(t)} ORDER BY r.id DESC LIMIT 50`)).map(requestOf);
}
/** أحدثُ طلبٍ لهذا الهدف (للعرض). */
export async function requestForTarget(ex: any, t: AiTarget): Promise<AccessRequest | null> {
  return (await requestsForTarget(ex, t))[0] ?? null;
}

/**
 * **حكمُ السائل على هذا الهدف** — `direct` · `approved` · `pending` · `rejected` · `needs_approval`.
 *  • `approved`: **اعتمادُه هو** (طالبُه) **ولم يُستعمل بعد** (`consumed_at`) **وهدفُه حيّ** (`targetDeadReason` عند الاستعمال) — فالاعتمادُ لاستعمالٍ واحد
 *    لطالبه، لا منحةٌ دائمة لكلّ مَن يفتح المعاينة. (والتتمّاتُ — الأجوبةُ و«أكمل» — تمرّ بإذن وظيفتها: `aiUseAuthTx` بـ`resume`.)
 *  • `pending`: طلبٌ معلَّقٌ لهذا الهدف (من أيٍّ كان — طلبٌ معلَّقٌ واحد لكلّ هدف).
 *  • `rejected`: آخرُ طلبٍ له رُفض. وإلّا `needs_approval` (لا طلب، أو سُحب، أو سقط، أو استُعمل).
 */
export async function aiUseVerdict(ex: any, session: any, t: AiTarget): Promise<{ verdict: AiUseVerdict; request: AccessRequest | null }> {
  if (aiDirect(session)) return { verdict: "direct", request: null };
  const list = await requestsForTarget(ex, t);
  const me = session?.userId ?? null;
  const own = list.filter((r) => me != null && r.requestedBy === me);
  const fresh = own.find((r) => r.status === "approved" && !r.consumedAt);
  if (fresh && !(await targetDeadReason(ex, { patientId: t.patientId, draftId: fresh.draftId, examId: fresh.examId }))) return { verdict: "approved", request: fresh };
  const pending = list.find((r) => r.status === "pending");
  if (pending) return { verdict: "pending", request: pending };
  const latest = own[0] ?? null;
  if (latest?.status === "rejected") return { verdict: "rejected", request: latest };
  return { verdict: "needs_approval", request: latest };
}

export interface AiDenial { status: 403; error: string; code: "ai_approval_required"; extra: Record<string, unknown> }
export type AiUseResult = { auth: AiAuth; denial?: undefined } | { denial: AiDenial; auth?: undefined };
/** إذنُ وظيفةٍ تُستأنف (الأجوبةُ و«أكمل»): طالبُ اعتمادها يكمل بلا طلبٍ جديد ما دام الاعتمادُ قائماً. */
export interface AiResume { patientId: number; draftId: number | null; examId: number | null; aiAuthUserId: number | null; aiAuthRequestId: number | null }
/**
 * **حارسُ كلّ بابٍ يضع وظيفةً لـ Bionic AI أو يستأنفها** — في معاملة الوضع بعد قفل المريض. **لا يكتب**: يعيد الإذنَ (`auth`) ليُختم على الوظيفة
 * في إدراجها (`stampAuthTx` — وهناك وحدَه يُعلَّم `consumed_at`)، أو سببَ الرفض ليرميه المُستدعي بنوع خطئه.
 */
export async function aiUseAuthTx(tx: any, session: any, t: AiTarget, opts: { resume?: AiResume | null } = {}): Promise<AiUseResult> {
  const me = session?.userId ?? null;
  if (aiDirect(session)) return { auth: { userId: me, requestId: null } };
  const r = opts.resume;
  if (r && r.aiAuthRequestId != null && me != null && r.aiAuthUserId === me
    && await requestAuthorizesTx(tx, r.aiAuthRequestId, { patientId: r.patientId, draftId: r.draftId, examId: r.examId })) {
    return { auth: { userId: me, requestId: r.aiAuthRequestId } };
  }
  const v = await aiUseVerdict(tx, session, t);
  if (v.verdict === "approved" && v.request) return { auth: { userId: me, requestId: v.request.id } };
  const verdict = v.verdict === "approved" || v.verdict === "direct" ? "needs_approval" : v.verdict;
  const error = verdict === "rejected" && v.request?.decisionNote
    ? `رُفض طلبُ استعمال Bionic AI: ${v.request.decisionNote} — يمكنك أن تطلب ثانيةً`
    : AI_APPROVAL_TEXTS[verdict];
  return { denial: { status: 403, error, code: "ai_approval_required", extra: { verdict, request: requestView(v.request) } } };
}
/** **يكمل وظيفتَه بلا طلبٍ جديد؟** — للعرض: وظيفةٌ نشطة أذن لها اعتمادُ السائل نفسِه وما زال قائماً (الأجوبةُ و«أكمل» تمرّ بـ`resume`). */
export async function aiContinuesJob(ex: any, session: any, job: { status: string; patientId: number; draftId: number | null; examId: number;
  aiAuthUserId: number | null; aiAuthRequestId: number | null } | null): Promise<boolean> {
  if (!job || !["queued", "running", "needs_answers"].includes(job.status)) return false;
  const me = session?.userId ?? null;
  if (job.aiAuthRequestId == null || me == null || job.aiAuthUserId !== me) return false;
  return requestAuthorizesTx(ex, job.aiAuthRequestId, { patientId: job.patientId, draftId: job.draftId, examId: job.draftId ? null : job.examId });
}
/** الحارسُ بصيغة «رفضٌ أو لا شيء» — للأبواب التي لا تضع وظيفةً بنفسها. */
export async function aiUseDenialTx(tx: any, session: any, t: AiTarget): Promise<AiDenial | null> {
  return (await aiUseAuthTx(tx, session, t)).denial ?? null;
}

// ══ دورةُ الطلب ═══════════════════════════════════════════════════════════════════════════════════
const audit = (tx: any, id: number, action: string, actor: AiAccessActor, branchId: number | null, newValues: unknown, notes: string) =>
  logAudit({ entityType: "physio_ai_access_request", entityId: id, action, userId: actor.userId, userName: actor.name, branchId, newValues, notes,
    ipAddress: actor.ip ?? null, userAgent: actor.userAgent ?? null, tx });

async function patientLabel(ex: any, patientId: number, branchId: number | null): Promise<string> {
  const p = rows(await ex.execute(sql`SELECT p.name, p.patient_code, b.name AS branch FROM patients p LEFT JOIN branches b ON b.id = ${branchId ?? 0}
    WHERE p.id = ${patientId}`))[0];
  return `${p?.name ?? `#${patientId}`}${p?.patient_code ? ` (${p.patient_code})` : ""}${p?.branch ? ` · ${p.branch}` : ""}`;
}
const cleanNote = (v: unknown, max = 1000): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim().slice(0, max);
  return t.length ? t : null;
};

/** **هل ما زال الهدفُ حيّاً؟** — `null` حيّ، وإلّا سببُ السقوط. المسوّدةُ مفتوحة (أو وُقّعت بالإصدار الثالث ومعاينتُها حيّة)، والمعاينةُ غيرُ ملغاة. */
export async function targetDeadReason(tx: any, t: { patientId: number; draftId: number | null; examId: number | null }): Promise<string | null> {
  const p = rows(await tx.execute(sql`SELECT deleted_at FROM patients WHERE id = ${t.patientId}`))[0];
  if (!p || p.deleted_at) return "patient_deleted";
  if (t.draftId) {
    const d = rows(await tx.execute(sql`SELECT patient_id, status, signed_exam_id FROM physio_exam_drafts WHERE id = ${t.draftId}`))[0];
    if (!d || Number(d.patient_id) !== t.patientId) return "draft_discarded";
    if (d.status === "discarded") return "draft_discarded";
    if (d.status === "signed") return d.signed_exam_id ? examDeadReason(tx, Number(d.signed_exam_id), t.patientId) : "draft_discarded";
    return null;
  }
  return t.examId ? examDeadReason(tx, t.examId, t.patientId) : "exam_cancelled";
}
async function examDeadReason(tx: any, examId: number, patientId: number): Promise<string | null> {
  const e = rows(await tx.execute(sql`SELECT me.patient_id, me.case_type, me.assessment,
      EXISTS (SELECT 1 FROM medical_exam_cancellations c WHERE c.exam_id = me.id) AS cancelled FROM medical_exams me WHERE me.id = ${examId}`))[0];
  if (!e || Number(e.patient_id) !== patientId) return "exam_cancelled";
  if (e.cancelled) return "exam_cancelled";
  if (e.case_type !== "physiotherapy" || !isExamV2(readStoredAssessment(e.assessment))) return "signed_without_ai";
  //  مراجعةُ المرحلة — معاينةٌ وُقّعت بعدها معاينةٌ أحدث (بأيّ استمارة) لم تعد ما يكتب عليه Bionic AI: طلبُها يسقط لا يُعتمد.
  if ((await newestAgentExamId(tx, patientId)) !== examId) return "exam_superseded";
  return null;
}

export const LAPSE_TEXTS: Record<string, string> = {
  draft_discarded: "تُجوهلت المسوّدة", signed_without_ai: "وُقّعت المعاينةُ بلا Bionic AI", patient_deleted: "نُقل المريضُ إلى السلّة",
  patient_merged: "دُمج ملفُّ المريض", exam_cancelled: "أُلغيت المعاينة", draft_superseded: "وُقّعت معاينةٌ أخرى للمريض", exam_superseded: "وُقّعت بعدها معاينةٌ أحدث للمريض", draft_closed: "أُغلقت المسوّدة",
};

/**
 * **«اطلب الاعتماد»** — مَن يعمل على المعاينة ولا يحقّ له مباشرةً (`mayWork` يحكمه الباب). الهدفُ مسوّدةٌ مفتوحة أو معاينةٌ على الاستمارة الثانية/الثالثة
 * حيّة. طلبٌ معلَّقٌ قائم ⟵ ٤٠٩ `ai_access_pending_exists`؛ ويحقّ له أصلاً (مباشر أو معتمَد) ⟵ ٤٠٩ `ai_access_not_needed`.
 */
export async function createRequest(p: { draftId?: unknown; examId?: unknown; note?: unknown; session: any; actor: AiAccessActor;
  mayWork: (patientId: number) => Promise<boolean> }): Promise<AccessRequest> {
  const idOf = (v: unknown) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
  const draftId = idOf(p.draftId), examId = idOf(p.examId);
  if ((draftId ? 1 : 0) + (examId ? 1 : 0) !== 1) throw new AiAccessError(400, "اختر المسوّدةَ أو المعاينة", "ai_access_target_required");
  //  المريضُ من الصفّ لا من الطلب.
  const pre = draftId
    ? rows(await db.execute(sql`SELECT patient_id, branch_id FROM physio_exam_drafts WHERE id = ${draftId}`))[0]
    : rows(await db.execute(sql`SELECT patient_id, branch_id FROM medical_exams WHERE id = ${examId}`))[0];
  if (!pre) throw new AiAccessError(404, draftId ? "المسوّدة غير موجودة" : "المعاينةُ غير موجودة", "ai_access_target_missing");
  const patientId = Number(pre.patient_id);
  if (!(await p.mayWork(patientId))) throw new AiAccessError(403, "يطلبه كاتبُ معاينة العلاج الطبيعي في فرع المريض", "ai_access_forbidden");
  const note = cleanNote(p.note);
  let created: AccessRequest;
  try {
    created = await db.transaction(async (tx) => {
      await lockPatientAgent(tx, patientId);
      let branchId: number | null = pre.branch_id == null ? null : Number(pre.branch_id);
      if (draftId) {
        const d = rows(await tx.execute(sql`SELECT patient_id, status, branch_id FROM physio_exam_drafts WHERE id = ${draftId} FOR UPDATE`))[0];
        if (!d || Number(d.patient_id) !== patientId) throw new AiAccessError(404, "المسوّدة غير موجودة", "ai_access_target_missing");
        if (d.status !== "open") throw new AiAccessError(409, "أُغلقت هذه المسوّدة", "draft_closed");
        branchId = d.branch_id == null ? branchId : Number(d.branch_id);
      }
      const dead = await targetDeadReason(tx, { patientId, draftId, examId });
      if (dead) {
        throw new AiAccessError(409, dead === "signed_without_ai" ? "المعاينةُ ليست على استمارة Bionic AI — ابدأ معاينةً جديدة بالمساعد" : LAPSE_TEXTS[dead] ?? "الهدفُ لم يعد قائماً",
          dead === "exam_cancelled" ? "exam_cancelled" : dead === "signed_without_ai" ? "not_v2" : dead);
      }
      const v = await aiUseVerdict(tx, p.session, { patientId, draftId, examId });
      if (v.verdict === "direct" || v.verdict === "approved") throw new AiAccessError(409, "يحقّ لك استعمالُ Bionic AI هنا بلا طلب", "ai_access_not_needed");
      if (v.verdict === "pending") throw new AiAccessError(409, AI_APPROVAL_TEXTS.pending, "ai_access_pending_exists", { request: requestView(v.request) });
      const ins = requestOf(rows(await tx.execute(sql`INSERT INTO physio_ai_access_requests (patient_id, draft_id, exam_id, branch_id, requested_by, requested_by_name, note)
        VALUES (${patientId}, ${draftId}, ${examId}, ${branchId}, ${p.actor.userId}, ${String(p.actor.name ?? "").trim() || "أخصائي"}, ${note}) RETURNING *`))[0]);
      await audit(tx, ins.id, "request", p.actor, branchId, { patientId, draftId, examId, note },
        `طلب ${ins.requestedByName} اعتمادَ استعمال Bionic AI ${draftId ? `لمسوّدة المعاينة #${draftId}` : `للمعاينة #${examId}`}`);
      await enqueueStaffEvent(tx, {
        event: "physio_ai_access_pending", excludeUserId: p.actor.userId,
        text: `🤖 طلبُ استعمال Bionic AI — ${await patientLabel(tx, patientId, branchId)} · من ${ins.requestedByName}${note ? ` · ملاحظته: ${note}` : ""}`,
        linkPath: "/physio/approvals?tab=aiaccess",
      });
      return ins;
    });
  } catch (e: any) {
    if (e?.code === "23505" && /uq_paar_pending_/.test(String(e?.constraint ?? ""))) {
      throw new AiAccessError(409, AI_APPROVAL_TEXTS.pending, "ai_access_pending_exists");
    }
    throw e;
  }
  notifyChange(null);
  return created;
}

/** **«سحب الطلب»** — طالبُه أو المسؤول؛ المعلَّقُ وحده. */
export async function withdrawRequest(id: number, actor: AiAccessActor): Promise<AccessRequest> {
  const pre = rows(await db.execute(sql`SELECT patient_id FROM physio_ai_access_requests WHERE id = ${id}`))[0];
  if (!pre) throw new AiAccessError(404, "الطلب غير موجود", "ai_access_missing");
  const out = await db.transaction(async (tx) => {
    await lockPatientAgent(tx, Number(pre.patient_id));
    const r = rows(await tx.execute(sql`SELECT * FROM physio_ai_access_requests WHERE id = ${id} FOR UPDATE`))[0];
    const cur = requestOf(r);
    if (!actor.isAdmin && cur.requestedBy !== actor.userId) throw new AiAccessError(403, "يسحبه طالبُه أو المسؤول", "ai_access_withdraw_forbidden");
    if (cur.status !== "pending") throw new AiAccessError(409, "الطلبُ ليس معلَّقاً", "ai_access_not_pending", { status: cur.status });
    const up = requestOf(rows(await tx.execute(sql`UPDATE physio_ai_access_requests SET status = 'withdrawn' WHERE id = ${id} RETURNING *`))[0]);
    await audit(tx, id, "withdraw", actor, cur.branchId, { status: "withdrawn" }, "سُحب طلبُ استعمال Bionic AI");
    return up;
  });
  notifyChange(null);
  return out;
}

/**
 * **قرارُ المسؤول العام** (`approve` | `reject`، والملاحظةُ اختيارية) — والمعلَّقُ وحده؛ وهدفٌ مات ⟵ يسقط الطلبُ و٤٠٩ `ai_access_lapsed`.
 * والقرارُ يصل طالبَه في تلغرام وفي التطبيق.
 */
export async function decideRequest(id: number, body: { decision?: unknown; note?: unknown }, actor: AiAccessActor): Promise<AccessRequest> {
  if (!actor.isAdmin && !actor.approver) throw new AiAccessError(403, "يعتمد طلبَ استعمال Bionic AI المسؤولُ العام أو المشرفُ العام", "ai_access_admin_only");
  const decision = body?.decision === "approve" ? "approved" : body?.decision === "reject" ? "rejected" : null;
  if (!decision) throw new AiAccessError(400, "القرارُ «اعتماد» أو «رفض»", "ai_access_decision_invalid");
  const note = cleanNote(body?.note);
  const pre = rows(await db.execute(sql`SELECT patient_id FROM physio_ai_access_requests WHERE id = ${id}`))[0];
  if (!pre) throw new AiAccessError(404, "الطلب غير موجود", "ai_access_missing");
  let lapsed = false;
  const out = await db.transaction(async (tx) => {
    await lockPatientAgent(tx, Number(pre.patient_id));
    const cur = requestOf(rows(await tx.execute(sql`SELECT * FROM physio_ai_access_requests WHERE id = ${id} FOR UPDATE`))[0]);
    if (cur.status !== "pending") throw new AiAccessError(409, "الطلبُ ليس معلَّقاً", "ai_access_not_pending", { status: cur.status });
    //  لا يقرّر المشرفُ طلبَه هو — يقرّره المسؤولُ (أو يُشعل له المسؤولُ «استخدام Bionic AI بلا اعتماد»).
    if (!actor.isAdmin && actor.userId != null && cur.requestedBy === actor.userId) {
      throw new AiAccessError(403, "لا تعتمد طلبَك أنت — يعتمده المسؤولُ العام", "ai_access_self_decide");
    }
    const dead = await targetDeadReason(tx, cur);
    if (dead) {
      await tx.execute(sql`UPDATE physio_ai_access_requests SET status = 'lapsed', lapse_reason = ${dead} WHERE id = ${id}`);
      await audit(tx, id, "lapse", actor, cur.branchId, { reason: dead }, `سقط طلبُ استعمال Bionic AI: ${LAPSE_TEXTS[dead] ?? dead}`);
      lapsed = true;
      return cur;
    }
    const up = requestOf(rows(await tx.execute(sql`UPDATE physio_ai_access_requests SET status = ${decision}, decided_by = ${actor.userId},
        decided_by_name = ${actor.name}, decided_at = now(), decision_note = ${note} WHERE id = ${id} RETURNING *`))[0]);
    await audit(tx, id, decision === "approved" ? "approve" : "reject", actor, cur.branchId, { status: decision, decisionNote: note },
      `${decision === "approved" ? "اعتمد" : "رفض"} ${actor.isAdmin ? "المسؤولُ" : "المشرفُ العام"} طلبَ ${cur.requestedByName} لاستعمال Bionic AI${note ? `: ${note}` : ""}`);
    const label = await patientLabel(tx, cur.patientId, cur.branchId);
    await enqueueStaffEvent(tx, {
      event: "physio_ai_access_decided", targetUserIds: [cur.requestedBy], excludeUserId: actor.userId,
      text: decision === "approved"
        ? `✅ اعتُمد طلبُك لاستعمال Bionic AI لـ${label} — افتح المعاينة واضغط «استعن بـ Bionic AI لكتابة الخطة العلاجية»`
        : `⛔ رُفض طلبُك لاستعمال Bionic AI لـ${label}${note ? `: ${note}` : ""}`,
      linkPath: cur.draftId ? `/patients/${cur.patientId}?exam-draft=1` : `/patients/${cur.patientId}`,
    });
    return up;
  });
  if (lapsed) {
    notifyChange(null);
    throw new AiAccessError(409, "سقط الطلب: لم تعد المعاينةُ أو المسوّدةُ قائمة", "ai_access_lapsed");
  }
  notifyChange(null);
  notifyUser(out.requestedBy, "opus");
  return out;
}

/**
 * **إسقاطُ المعلَّق — والمعتمَدِ الذي لم يُستعمل —** حين يموت هدفُه (مراجعةُ المرحلة: توقيعُ المسوّدة بلا Bionic AI يُنهي اعتمادَها أيضاً، فلا تُرقّى
 * المعاينةُ لاحقاً ويُستعمل عليها اعتمادٌ قديم) — داخل معاملة المُستدعي (وأقفالُه قبله). بالمريض كلِّه، أو بالمسوّدة، أو بالمعاينة (ومسوّداتها الموقّعة فيها).
 * لا تلغرامَ للسقوط: الطالبُ يرى «يحتاج اعتماد» في التطبيق.
 */
export async function lapsePendingAiAccessTx(tx: any, by: { patientId?: number; draftId?: number; examId?: number }, reason: string): Promise<number> {
  const where = by.draftId ? sql`draft_id = ${by.draftId}`
    : by.examId ? sql`(exam_id = ${by.examId} OR draft_id IN (SELECT d.id FROM physio_exam_drafts d WHERE d.signed_exam_id = ${by.examId}))`
    : by.patientId ? sql`patient_id = ${by.patientId}` : null;
  if (!where) return 0;
  const r = rows(await tx.execute(sql`UPDATE physio_ai_access_requests SET status = 'lapsed', lapse_reason = ${reason}
     WHERE (status = 'pending' OR (status = 'approved' AND consumed_at IS NULL)) AND ${where} RETURNING id, branch_id`));
  for (const x of r) {
    await logAudit({ entityType: "physio_ai_access_request", entityId: Number(x.id), action: "lapse", userId: null, userName: "النظام",
      branchId: x.branch_id == null ? null : Number(x.branch_id), newValues: { reason }, notes: `سقط طلبُ استعمال Bionic AI: ${LAPSE_TEXTS[reason] ?? reason}`, tx });
  }
  return r.length;
}

/**
 * **طلباتُ معاينةٍ لم تعد ما يكتب عليه Bionic AI** (مراجعةُ المرحلة) — في المصالحة: معاينةٌ أحدث وُقّعت (بأيّ استمارة) أو بُدّل اختصاصُها ⟵ المعلَّقُ
 * والمعتمَدُ غيرُ المستعمَل على ما سواها يسقط (`exam_superseded`)، فلا يبقى في طابور المسؤول ولا شارته طلبٌ لا أثرَ لاعتماده.
 */
export async function lapseStaleExamRequestsTx(tx: any, patientId: number, newestAgentExam: number | null): Promise<number> {
  const r = rows(await tx.execute(sql`UPDATE physio_ai_access_requests r SET status = 'lapsed', lapse_reason = 'exam_superseded'
     WHERE r.patient_id = ${patientId} AND (r.status = 'pending' OR (r.status = 'approved' AND r.consumed_at IS NULL))
       AND COALESCE(r.exam_id, (SELECT d.signed_exam_id FROM physio_exam_drafts d WHERE d.id = r.draft_id AND d.status = 'signed')) IS NOT NULL
       AND COALESCE(r.exam_id, (SELECT d.signed_exam_id FROM physio_exam_drafts d WHERE d.id = r.draft_id AND d.status = 'signed')) IS DISTINCT FROM ${newestAgentExam}
     RETURNING r.id, r.branch_id`));
  for (const x of r) {
    await logAudit({ entityType: "physio_ai_access_request", entityId: Number(x.id), action: "lapse", userId: null, userName: "النظام",
      branchId: x.branch_id == null ? null : Number(x.branch_id), newValues: { reason: "exam_superseded" }, notes: `سقط طلبُ استعمال Bionic AI: ${LAPSE_TEXTS.exam_superseded}`, tx });
  }
  return r.length;
}

/** **طلباتُ «اعتمادات العلاج الطبيعي»** للمسؤول — المعلَّقةُ أو المقرَّرة، بالمريض وملفّه وفرعه وطالبه وملاحظته. */
export async function listRequests(view: "pending" | "decided", viewerId: number | null = null): Promise<Record<string, unknown>[]> {
  const list = rows(await db.execute(sql`SELECT r.*, p.name AS patient_name, p.patient_code, b.name AS branch_name
      FROM physio_ai_access_requests r JOIN patients p ON p.id = r.patient_id LEFT JOIN branches b ON b.id = r.branch_id
     WHERE ${view === "pending" ? sql`r.status = 'pending' AND p.deleted_at IS NULL` : sql`r.status IN ('approved','rejected')`}
     ORDER BY ${view === "pending" ? sql`r.requested_at ASC, r.id ASC` : sql`r.decided_at DESC NULLS LAST, r.id DESC`} LIMIT 200`));
  return list.map((r) => ({ ...requestView(requestOf(r)), patientId: Number(r.patient_id), patientName: r.patient_name ?? null,
    patientCode: r.patient_code ?? null, branchId: r.branch_id == null ? null : Number(r.branch_id), branchName: r.branch_name ?? null,
    //  طلبُ السائل نفسِه — المشرفُ لا يقرّره (`ai_access_self_decide`)، فتُخفى أزرارُه.
    mine: viewerId != null && Number(r.requested_by) === viewerId }));
}
export async function pendingRequestCount(): Promise<number> {
  return Number(rows(await db.execute(sql`SELECT count(*)::int AS n FROM physio_ai_access_requests r JOIN patients p ON p.id = r.patient_id
    WHERE r.status = 'pending' AND p.deleted_at IS NULL`))[0]?.n ?? 0);
}
