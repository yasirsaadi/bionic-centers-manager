// **الدفعُ بالكي كارت** (طلبُ المالك ٢٠٢٦-١٢-٠٦، §4.je) — قواعدُ يشترك فيها الخادمُ والواجهة.
//
// نافذةُ الدفع ترسل `qiCardId` في جسم الطلب نفسِه (لا شيء = نقد)، والكاتبُ الواحد لكلّ دفعة (`insertPaymentRow`) يقرؤه ويختم به
// كلَّ صفٍّ بمالٍ موجب يكتبه الطلب — لا الهديةَ بلا مبلغ ولا الاسترجاعَ السالب.

export const QI_CARD_LABEL_MAX = 60;

/** نصُّ علامة نافذة الدفع وتنبيهُها للموظّف. */
export const QI_CARD_CHECKBOX_LABEL = "الدفع كي كارت (حوالة)";
/** الخيارُ ظاهرٌ ومطفأ قبل كتابة المبلغ المدفوع (طلبُ المالك ٢٠٢٦-١٢-١٦). */
export const QI_CARD_DISABLED_HINT = "اكتب المبلغ المدفوع أولاً، ثمّ علّم هذه الإشارة إن حوّله المريضُ على الكي كارت.";
export const QI_CARD_HINT = "إذا حوّل المريضُ المبلغ على الكي كارت علّم هذه الإشارة واختر البطاقة — وإلّا يُسجَّل نقداً.";
export const QI_CARD_PICK_ERROR = "اختر بطاقة الكي كارت التي وصلها المبلغ";
export const QI_CARD_INVALID_ERROR = "بطاقة الكي كارت غير موجودة أو موقوفة — اختر بطاقةً أخرى";

/** `qiCardId` من جسم الطلب: غائبٌ أو فارغ ⟵ `null` (نقد)، ورقمٌ صحيح موجب ⟵ هو، وغيرُ ذلك ⟵ `NaN` (يُردّ ٤٠٠). */
export function parseQiCardId(v: unknown): number | null {
  if (v === undefined || v === null || v === "" || v === false) return null;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : NaN;
}

/** اسمُ البطاقة بعد التهذيب، أو `null` إن كان فارغاً أو أطول من الحدّ. */
export function cleanQiCardLabel(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+/g, " ").trim();
  return t.length >= 1 && t.length <= QI_CARD_LABEL_MAX ? t : null;
}

export type QiCardOption = { id: number; label: string; branchIds: number[]; active: boolean };

/** بطاقاتُ الفرع النشطة — وإن لم تكن للفرع بطاقة فكلُّ النشطة (لا يُردّ الموظّفُ عن الشبّاك لنقصٍ في القائمة). */
export function qiCardsForBranch(cards: readonly QiCardOption[], branchId: number | null | undefined): QiCardOption[] {
  const active = cards.filter((c) => c.active);
  if (branchId == null) return active;
  const own = active.filter((c) => c.branchIds.includes(Number(branchId)));
  return own.length > 0 ? own : active;
}

/** مجموعُ وارد اليوم مفصَّلاً: النقدُ والكي كارت ولكلّ بطاقة. */
export function splitIncomeByMethod(rows: readonly { amount: number; qiCard?: string | null }[]): {
  cash: number; qi: number; byCard: { label: string; amount: number }[];
} {
  let cash = 0, qi = 0;
  const by = new Map<string, number>();
  for (const r of rows) {
    const a = Number(r.amount) || 0;
    if (r.qiCard) { qi += a; by.set(r.qiCard, (by.get(r.qiCard) ?? 0) + a); } else cash += a;
  }
  return { cash, qi, byCard: Array.from(by, ([label, amount]) => ({ label, amount })) };
}
