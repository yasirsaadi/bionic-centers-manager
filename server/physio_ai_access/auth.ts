// **مَن أذن لهذه الوظيفة؟** (§4.hf — مراجعةُ المرحلة) — كلُّ وظيفةٍ لـ Bionic AI تحمل إذنَها (`ai_auth_user_id` · `ai_auth_request_id`، ترحيل ٢٠٤):
//
//  • **مباشر**: مَن وضعها مسؤولٌ عام أو حاملُ «استخدام Bionic AI بلا اعتماد» — `ai_auth_user_id` وحده.
//  • **باعتماد**: طلبٌ معتمَد لهذا الهدف (`ai_auth_request_id`) وطالبُه (`ai_auth_user_id`). **والاعتمادُ لاستعمالٍ واحد**: أوّلُ وظيفةٍ يضعها يُعلَّم
//    `consumed_at`، وبعدها لا يضع وظيفةً جديدة بيد أحد — يكمل وظيفتَه وتتمّاتِها وحدها (الأجوبةُ و«أكمل» بيد طالبه، والتوقيعُ واعتمادُ العلامة والمصالِحُ،
//    وتنقيحُ طالبه نفسِه للمعاينة).
//  • **ويُعاد الفحصُ عند التشغيل** (`jobAuthBlocker` في `assertRunnable`): أُطفئ المفتاحُ أو لم يعد مسؤولاً، أو سقط الاعتماد ⟵ تُلغى بـ`ai_access_revoked`.
//  • **والمُطلِقُ التلقائيّ يرث إذنَ سلسلته** (`autoAuthForExamTx`): الفاعلُ مباشرٌ الآن، أو آخرُ وظيفةٍ على المعاينة (أو مسوّدتها) بإذنٍ ما زال قائماً —
//    **والتنقيحُ لا يرثه إلّا صاحبُه**: زميلٌ بلا مفتاح يصحّح حرفاً في معاينةٍ بدأها المسؤولُ لا يُطلق تشغيلاً مدفوعاً.
//  والوظائفُ قبل ٢٠٤ (بلا إذنٍ مسجَّل): تكمل إن كان طالبُها مباشراً الآن أو لم يكن لها طالب (تلقائيةٌ قديمة)، ولا يرثها تلقائيٌّ جديد.
import { sql } from "drizzle-orm";

const rows = (r: any): Record<string, any>[] => (r?.rows ?? []) as Record<string, any>[];

export interface AiAuth { userId: number | null; requestId: number | null }

/** **مباشرٌ الآن؟** — من صفّ الحساب حيّاً: فعّال، ومسؤولٌ عام أو يحمل المفتاح. */
export async function userAiDirectNow(ex: any, userId: number | null | undefined): Promise<boolean> {
  if (userId == null) return false;
  const u = rows(await ex.execute(sql`SELECT role, can_use_bionic_ai, is_active FROM system_users WHERE id = ${userId}`))[0];
  return Boolean(u) && u.is_active !== false && (u.role === "admin" || Boolean(u.can_use_bionic_ai));
}
export async function userIsAdminNow(ex: any, userId: number | null | undefined): Promise<boolean> {
  if (userId == null) return false;
  const u = rows(await ex.execute(sql`SELECT role, is_active FROM system_users WHERE id = ${userId}`))[0];
  return Boolean(u) && u.is_active !== false && u.role === "admin";
}

/** **الطلبُ ما زال يأذن لهذه الوظيفة؟** — معتمَدٌ (لم يسقط)، بمريضها نفسِه، وهدفُه مسوّدتُها أو معاينتُها أو مسوّدةٌ وُقّعت فيها. */
export async function requestAuthorizesTx(ex: any, requestId: number, job: { patientId: number; draftId: number | null; examId: number | null }): Promise<boolean> {
  const r = rows(await ex.execute(sql`SELECT r.patient_id, r.status, r.draft_id, r.exam_id,
      (SELECT d.signed_exam_id FROM physio_exam_drafts d WHERE d.id = r.draft_id) AS draft_exam_id
    FROM physio_ai_access_requests r WHERE r.id = ${requestId}`))[0];
  if (!r || r.status !== "approved" || Number(r.patient_id) !== job.patientId) return false;
  const draftId = r.draft_id == null ? null : Number(r.draft_id);
  const examId = r.exam_id == null ? null : Number(r.exam_id);
  const draftExamId = r.draft_exam_id == null ? null : Number(r.draft_exam_id);
  if (job.draftId != null) return draftId === job.draftId;
  if (!job.examId) return false;
  return examId === job.examId || (draftExamId != null && draftExamId === job.examId);
}

/** **إذنُ وظيفةٍ قائمة** — `null` إن ما زال قائماً، وإلّا `ai_access_revoked`. */
export async function jobAuthBlocker(ex: any, job: { id?: number; kind: string; patientId: number; draftId: number | null; examId: number | null;
  requestedBy: number | null; aiAuthUserId?: number | null; aiAuthRequestId?: number | null }): Promise<string | null> {
  const examId = job.draftId ? null : job.examId || null;
  //  التجربةُ (C6) للمسؤول وحده — وبقي مسؤولاً.
  if (job.kind === "eval") return (await userIsAdminNow(ex, job.aiAuthUserId ?? job.requestedBy)) ? null : "ai_access_revoked";
  if (job.aiAuthRequestId != null) {
    return (await requestAuthorizesTx(ex, job.aiAuthRequestId, { patientId: job.patientId, draftId: job.draftId, examId })) ? null : "ai_access_revoked";
  }
  if (job.aiAuthUserId != null) return (await userAiDirectNow(ex, job.aiAuthUserId)) ? null : "ai_access_revoked";
  //  قبل ٢٠٤: تلقائيٌّ بلا طالب يكمل، وما طلبه أحدٌ يكمل ما دام مباشراً الآن.
  if (job.requestedBy == null) return null;
  return (await userAiDirectNow(ex, job.requestedBy)) ? null : "ai_access_revoked";
}

/**
 * **إذنُ المُطلِق التلقائيّ** على المعاينة (`enqueueTx` بمُطلِقٍ تلقائيّ): الفاعلُ مباشرٌ الآن ⟵ إذنُه؛ وإلّا آخرُ وظيفةٍ على هذه المعاينة أو مسوّدتها
 * بإذنٍ مسجَّلٍ ما زال قائماً ⟵ يُورَث (والتنقيحُ `exam_revised` يرثه صاحبُ الإذن وحده). وإلّا `null` ⟵ لا تشغيل (`ai_approval_required`).
 */
export async function autoAuthForExamTx(tx: any, p: { examId: number; patientId: number; actorUserId: number | null; trigger: string }): Promise<AiAuth | null> {
  if (await userAiDirectNow(tx, p.actorUserId)) return { userId: p.actorUserId, requestId: null };
  const lineage = rows(await tx.execute(sql`SELECT j.id, j.kind, j.patient_id, j.exam_id, j.draft_id, j.requested_by, j.ai_auth_user_id, j.ai_auth_request_id
      FROM physio_agent_jobs j
     WHERE j.kind <> 'eval' AND j.patient_id = ${p.patientId} AND (j.ai_auth_user_id IS NOT NULL OR j.ai_auth_request_id IS NOT NULL)
       AND (j.exam_id = ${p.examId} OR j.draft_id IN (SELECT d.id FROM physio_exam_drafts d WHERE d.signed_exam_id = ${p.examId}))
     ORDER BY j.id DESC LIMIT 5`));
  for (const j of lineage) {
    const auth: AiAuth = { userId: j.ai_auth_user_id == null ? null : Number(j.ai_auth_user_id), requestId: j.ai_auth_request_id == null ? null : Number(j.ai_auth_request_id) };
    if (p.trigger === "exam_revised" && (p.actorUserId == null || auth.userId !== p.actorUserId)) continue;
    const ok = auth.requestId != null
      //  وظيفةُ المسوّدة ورثتها المعاينةُ الموقّعة منها: الطلبُ يُقرأ على المعاينة (والمسوّدةُ الموقّعة فيها منه).
      ? await requestAuthorizesTx(tx, auth.requestId, { patientId: p.patientId, draftId: null, examId: p.examId })
      : await userAiDirectNow(tx, auth.userId);
    if (ok) return auth;
  }
  return null;
}

/** **أوّلُ استعمالٍ للاعتماد** — في معاملة إدراج الوظيفة نفسِها: فلا يُعلَّم اعتمادٌ لم تُوضع به وظيفة. */
export async function stampAuthTx(tx: any, jobId: number, auth: AiAuth): Promise<void> {
  await tx.execute(sql`UPDATE physio_agent_jobs SET ai_auth_user_id = ${auth.userId}, ai_auth_request_id = ${auth.requestId} WHERE id = ${jobId}`);
  if (auth.requestId != null) await tx.execute(sql`UPDATE physio_ai_access_requests SET consumed_at = now() WHERE id = ${auth.requestId} AND consumed_at IS NULL`);
}
