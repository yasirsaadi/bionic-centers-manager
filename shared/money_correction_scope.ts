// **ما يطلبه غيرُ المسؤول على سطرٍ من سطور المال** (§4.ce — وتكملتُه ٢٠٢٦-١٢-١٣: «صلاحيات مسؤول كاملة للمحاسب في إدارة الأموال
// بشرط أن يأتيني اعتمادٌ للتعديل والحذف»). القاعدةُ هي ما يعدّله المسؤولُ مباشرةً من الدفتر (`PATCH`/`DELETE /api/cash-book/rows`)
// حرفاً بحرف، وغيرُه يطلبه فيُنفَّذ عند الاعتماد — فلا يطلب الموظّفُ ما لا يقدر عليه المسؤولُ نفسُه.
//   • المصروفُ: المبلغُ والبابُ والوصفُ والحذف.
//   • نسبةُ العتبة (مصروف): المبلغُ والوصفُ والحذف — والبابُ لا يتغيّر.
//   • نسبةُ المستشفى اليدوية (قبل العزل التلقائيّ): الوصفُ والحذف — مبلغُها من وارد اليوم؛ والتلقائيةُ لا يمسّها أحد.
//   • «وارد آخر» و«تحويل إلى قاصة الدكتور»: المبلغُ والوصفُ والحذف.
//   • «نهاية الوارد» إلى قاصة ذمّة المستشفى: الوصفُ والحذف — مبلغُه لا يُعدَّل (يُحذف ويُكتب).
//   • وما سواها (الدفعات، وعودةُ التسوية، والنسبُ المحسوبة، واستلامُ النسبة، والسحبُ من القاصتين) لا طلبَ عليه هنا.
import { hospitalAutoApplies } from "./hospital_ratio";
import { HOSPITAL_RATIO_CATEGORY, ATABAH_RATIO_CATEGORY } from "./cash_book";

export interface CorrectionScope { amount: boolean; category: boolean; note: boolean; delete: boolean }

export const CORRECTABLE_ENTRY_KINDS = ["income_other", "dr_transfer", "custody_out"] as const;

export function correctionScopeFor(t: {
  type: "expense" | "cash_book_entry"; kind?: string | null; category?: string | null; date?: string | null;
}): CorrectionScope | null {
  if (t.type === "expense") {
    if (t.category === HOSPITAL_RATIO_CATEGORY) {
      if (t.date && hospitalAutoApplies(String(t.date).slice(0, 10))) return null;
      return { amount: false, category: false, note: true, delete: true };
    }
    if (t.category === ATABAH_RATIO_CATEGORY) return { amount: true, category: false, note: true, delete: true };
    return { amount: true, category: true, note: true, delete: true };
  }
  if (t.kind === "income_other" || t.kind === "dr_transfer") return { amount: true, category: false, note: true, delete: true };
  if (t.kind === "custody_out") return { amount: false, category: false, note: true, delete: true };
  return null;
}
