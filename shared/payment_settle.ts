// **«سداد من المتبقي» — دفعةٌ تُطرح من دين القسم بلا جلسات** (طلبُ المالك ٢٠٢٦-١١-٣٠، واقعةُ فوزية فياض جوبان):
// «يجب أن تفتح تسجيل دفعة فيظهر الباقي عليها، ثمّ يقوم موظّف الحسابات بتسجيل الرقم الذي يريد ليُطرح منها،
//  شرطٌ أكيد ألّا يكون أكثر من الباقي عليها». مريضُ العلاج الطبيعيّ كانت النافذةُ تفرض عليه نوعَ جلسةٍ وعددَها
// وتضع المبلغَ بسعرها مقفولاً — فلا طريقَ لسداد دينٍ قائم إلّا بشراء جلساتٍ لم يطلبها.
//
// القاعدةُ هنا وحدها، يقرؤها الخادمُ (الحارسُ الحقيقيّ — تحت قفل المريض) والنافذةُ (العرضُ والتنبيهُ قبل الإرسال).

/** وسمُ الدفعة: قسمُ العلاج الطبيعيّ بلا نوع جلسة — يُحلّ إلى قسمه (`caseTypeOfPaymentTag`) وإلى حساب إيراده (4100). */
export const SETTLE_PHYSIO_TAG = "علاج طبيعي";

export const SETTLE_MODE_LABEL = "سداد من المتبقي";
export const BUY_SESSIONS_LABEL = "شراء جلسات جديدة";

/** المتبقي على القسم بالدينار الصحيح — والسالبُ (رصيدٌ للمريض) صفر. */
export function caseRemaining(cost: unknown, paid: unknown): number {
  const c = Number(cost) || 0;
  const p = Number(paid) || 0;
  return Math.max(0, Math.round(c - p));
}

/**
 * سببُ ردّ مبلغ السداد أو `null` إن صحّ: موجبٌ صحيح، ولا يتجاوز المتبقي.
 * والنصُّ يُعرض للموظّف كما هو (النافذةُ والخادم).
 */
export function settleAmountError(amount: unknown, remaining: number, fmt: (n: number) => string = String): string | null {
  const a = Number(amount);
  if (!Number.isFinite(a) || a <= 0) return "اكتب المبلغ المدفوع";
  if (!Number.isInteger(a)) return "المبلغ يجب أن يكون عدداً صحيحاً";
  if (remaining <= 0) return "لا يوجد مبلغ متبقٍّ على هذا القسم";
  if (a > remaining) return `المبلغ أكبر من المتبقي على القسم (${fmt(remaining)}) — لا يُقبل أكثر من المتبقي`;
  return null;
}
