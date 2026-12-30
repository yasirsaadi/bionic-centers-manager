// ما يشترك فيه نوعا الهدف في طابور طلبات التصحيح (`financial_correction_requests`): **الدفعةُ** (`correction_store.ts`) و**تكلفةُ القسم**
// (`case_cost_request.ts` — §4.hh التكملة ٣، ترحيل ٢٠٧). في ملفٍّ مستقلّ كي لا يستورد أحدُهما الآخرَ دائرياً.

import { sql } from "drizzle-orm";
import { notifyPaymentCorrectionDecided } from "../staff_telegram/notify";
import { correctionChangeLines } from "@shared/payment_correction_access";

/** خطأُ عملٍ بحالة HTTP — تُرجعها النقطة كما هي بدل 500. و`code` رمزٌ تقرؤه الشاشة (مثل `case_has_sale_price_correction`). */
export class CorrectionError extends Error {
  status: number;
  code?: string;
  /** حقولٌ تُدمج في الردّ (أرقامُ سؤال «كلفة القسم القديم» — §4.kl). */
  data?: Record<string, unknown>;
  constructor(message: string, status = 400, code?: string, data?: Record<string, unknown>) {
    super(message);
    this.name = "CorrectionError";
    this.status = status;
    if (code) this.code = code;
    if (data) this.data = data;
  }
}

/**
 * **ردُّ القرار لطالبه** (§4.hh — `payment_correction_decided`) — في معاملة القرار: قرارٌ ارتدّ لا يترك تنبيهاً. وطلبٌ بلا طالبٍ مسجَّل لا يُنبَّه به.
 * والنصُّ بنوع الهدف: «لتعديل دفعة» أو «لتعديل تكلفة قسم»، وقبل ← بعد من المصدر الواحد (`correctionChangeLines`).
 */
export async function notifyCorrectionDecidedTx(tx: any, reqRow: any, approved: boolean, note: string | null, patientIdOverride?: number): Promise<void> {
  if (reqRow.requestedBy == null) return;
  const targetType = reqRow.targetType ?? reqRow.target_type;
  await notifyPaymentCorrectionDecided(tx, {
    requesterUserId: Number(reqRow.requestedBy), approved, requestId: Number(reqRow.id),
    patientId: patientIdOverride ?? Number(reqRow.patientId), branchId: reqRow.branchId ?? null,
    kind: reqRow.action === "delete" ? "حذف" : "تعديل",
    changes: correctionChangeLines(targetType, reqRow.action, reqRow.beforeSnapshot, reqRow.requestedPatch),
    note: note && String(note).trim() ? String(note).trim() : null,
    subject: targetType === "case_cost" || targetType === "sale_price" || targetType === "operation_reversal" ? targetType : "payment",
  });
}

/**
 * **مريضُ «المحذوفات» لا يُعتمد طلبٌ على ملفّه** (تحقّقُ الفرع ٢٠٢٦-١١-٢٩): السلّةُ تحفظ مالَه كما كان يومَ حذفه (`deleted_total_cost` …)
 * والاستعادةُ تعيده كما هو (§4.g) — واعتمادٌ من «طلبات التصحيح» (ولا شيءَ فيها يقول إنّ صاحبَه محذوف) كان يحرّك تكلفتَه ودفعاتِه تحت لقطةٍ
 * لا تعرف ذلك. والقلمُ المباشر يردّه أصلاً (`storage.getPatient` لا يرى المحذوف) — فالاعتمادُ يفعل ما يفعله القلم. والرفضُ مفتوح.
 */
export const PATIENT_IN_TRASH_APPROVAL_MESSAGE =
  "المريضُ في «المحذوفات» — لا يُعتمد طلبٌ على ملفّه وهو فيها، فمالُه محفوظٌ كما كان يومَ حذفه. استعِده من «المحذوفات» ثمّ اعتمد الطلب، أو ارفضه.";

/**
 * **قفلُ مريض الطلب قبل صفّ الطلب** (تحقّقُ الفرع ٢٠٢٦-١١-٢٩): ترتيبُ كتّاب المريض واحد — القفلُ الاستشاريّ ٩١٩ ⟵ صفُّ المريض ⟵ ما تحته.
 * والطلبُ الجديد يأخذ ٩١٩ ثمّ يُسقط المعلَّقَ المتقادم بتحديث صفّه (`lapseStaleRequestTx` · `lapseStaleCaseCostRequestTx`)، والاعتمادُ كان يقفل
 * صفَّ الطلب ثمّ ٩١٩ — فاعتمادُ المتقادم وطلبٌ جديد على الهدف نفسِه في اللحظة نفسِها جمودٌ (40P01) يُسقط أحدَهما بـ٥٠٠. فالاعتمادُ يقرأ هدفَ
 * الطلب بلا قفل، ويقفل مريضَه أوّلاً، ثمّ صفَّ الطلب، ثمّ يُعاد فحصُ كلِّ شيءٍ تحته كما كان.
 *
 * مريضُ الدفعة من صفّها الآن (كما يقرؤه `storage.lockPatientForPaymentWriteTx`) وإلّا من الطلب — والدمجُ يُغلق طلباتِ المصدر في معاملته فلا
 * يُعتمد طلبٌ تحرّكت دفعتُه. `null` = لا طلبَ بهذا الرقم.
 */
export async function lockRequestPatientTx(tx: any, requestId: number): Promise<number | null> {
  const r: any = await tx.execute(sql`
    SELECT fcr.patient_id,
           CASE WHEN fcr.target_type = 'payment' THEN (SELECT p.patient_id FROM payments p WHERE p.id = fcr.target_id) END AS payment_patient_id
      FROM financial_correction_requests fcr
     WHERE fcr.id = ${requestId}`);
  const row = (r.rows ?? [])[0];
  if (!row) return null;
  const patientId = Number(row.payment_patient_id ?? row.patient_id);
  if (Number.isInteger(patientId) && patientId > 0) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(919, ${patientId})`);
    await tx.execute(sql`SELECT id FROM patients WHERE id = ${patientId} FOR UPDATE`);
  }
  return patientId;
}
