// ما يشترك فيه نوعا الهدف في طابور طلبات التصحيح (`financial_correction_requests`): **الدفعةُ** (`correction_store.ts`) و**تكلفةُ القسم**
// (`case_cost_request.ts` — §4.hh التكملة ٣، ترحيل ٢٠٧). في ملفٍّ مستقلّ كي لا يستورد أحدُهما الآخرَ دائرياً.

import { notifyPaymentCorrectionDecided } from "../staff_telegram/notify";
import { correctionChangeLines } from "@shared/payment_correction_access";

/** خطأُ عملٍ بحالة HTTP — تُرجعها النقطة كما هي بدل 500. و`code` رمزٌ تقرؤه الشاشة (مثل `case_has_sale_price_correction`). */
export class CorrectionError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status = 400, code?: string) {
    super(message);
    this.name = "CorrectionError";
    this.status = status;
    if (code) this.code = code;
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
    subject: targetType === "case_cost" ? "case_cost" : "payment",
  });
}
