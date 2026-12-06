/**
 * **حارسُ البيع أثناء انتظار المعاينة** (§4.jc) — القاعدةُ والرسالةُ في `shared/pending_exam_sale.ts`.
 *
 * «ينتظر المعاينة» = ظاهرٌ الآن في «معايناتي» لقسم أجهزة، بقائمة عمل الطبيب نفسِها (`getWorklist`) مقصورةً على
 * المريض وبلا نطاق فرع: الطلبُ في فرعٍ آخر يحجب البيعَ هنا أيضاً، فالتكرارُ لا يعرف الفروع.
 */
import { getWorklist } from "./store";
import { requestedItemLabel } from "@shared/prosthetic_parts";
import {
  PENDING_EXAM_SALE_CODE, SALE_BLOCKING_EXAM_SPECIALTIES, pendingExamSaleMessage, type PendingExamItem,
} from "@shared/pending_exam_sale";

export async function pendingDeviceExamsFor(patientId: number): Promise<PendingExamItem[]> {
  const rows = await getWorklist([...SALE_BLOCKING_EXAM_SPECIALTIES], null, { patientId });
  return rows.map((r) => ({
    caseType: r.caseType,
    itemLabel: r.episodeId !== null
      ? requestedItemLabel(r.requestedItem, r.caseType, r.extraComponents)
      : null,
    waitingSince: r.waitingSince,
  }));
}

/**
 * يردّ ٤٠٩ بالرسالة ويعيد `true` حين يجب أن يقف البيع — والمنادي يعود بلا كتابة.
 * يُستدعى بعد فحص الصلاحية والنطاق وقبل أيّ كتابة.
 */
export async function refuseSaleIfExamPending(res: any, patientId: number): Promise<boolean> {
  const items = await pendingDeviceExamsFor(patientId);
  if (items.length === 0) return false;
  res.status(409).json({ error: pendingExamSaleMessage(items), code: PENDING_EXAM_SALE_CODE, pendingExams: items });
  return true;
}
