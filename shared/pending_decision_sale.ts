/**
 * **بيعُ جزءٍ لمريضٍ تنتظر معاينتُه الموقَّعة الحسم — تنبيهٌ لا منع** (طلبُ المالك ٢٠٢٦-١٢-١٩، §4.jz).
 *
 * الواقعة: وقّع الطبيبُ معاينةَ سليمة صباح فرحان، وبعد دقيقةٍ سُجّل بيعُها من «شراء جزء» بدل «إتمام البيع» على بطاقتها.
 * «شراء جزء» يفتح جهازاً ثانياً، فبقي جهازُ المعاينة «لم يُبَع» وبقيت البطاقةُ في «بانتظار الحسم» — ومَن يضغط «إتمام البيع»
 * عليها بعدها يسجّل بيعاً ثانياً. وحارسُ §4.jc يقف قبل التوقيع وحده.
 *
 * فالقاعدة: **لافتةٌ صفراء** في «شراء جزء» حين تنتظر معاينةٌ موقَّعة الحسمَ في القسم نفسِه، وزرٌّ إلى بطاقتها، و«أكمل البيع من هنا»
 * يُعلَّم قبل الحفظ (قاعدةُ المالك الدائمة: التنبيهُ بدل الحظر — والخادمُ لا يمنع). **وسطرٌ أصفر على بطاقة الحسم** حين وقع بيعٌ كهذا.
 */
import { requestedItemLabel } from "./prosthetic_parts";
import { formatDate } from "./digits";

export type PendingDecisionItem = {
  followupId: number;
  /** عنوانُ ما طُلب بالعربية، أو `null` لمتابعةٍ بلا جهاز. */
  itemLabel: string | null;
  signedAt: string | null;
};

export function pendingDecisionItemOf(row: {
  followupId: number; signedAt: string | null; requestedItem: string | null; extraComponents: string[];
}, serviceType: string): PendingDecisionItem {
  return {
    followupId: row.followupId,
    itemLabel: row.requestedItem ? requestedItemLabel(row.requestedItem, serviceType, row.extraComponents) : null,
    signedAt: row.signedAt,
  };
}

/** الرسالةُ الواحدة — تقول ما حدث وما يُفعل، ولا تمنع. */
export function pendingDecisionSaleMessage(items: PendingDecisionItem[]): string | null {
  if (items.length === 0) return null;
  const what = items
    .map((it) => [it.itemLabel, it.signedAt ? `وُقّعت ${formatDate(it.signedAt)}` : null].filter(Boolean).join(" — "))
    .filter((t) => t.length > 0);
  return "لهذا المريض معاينةٌ وقّعها الطبيب وتنتظر الحسم"
    + (what.length > 0 ? ` (${what.join(" · ")})` : "")
    + ". إن كان هذا البيعُ ما قرّره الطبيب فسجّله من «إتمام البيع» على بطاقتها — "
    + "البيعُ من هنا يفتح جهازاً ثانياً، وتبقى البطاقةُ في «بانتظار الحسم» فقد يتكرّر البيع.";
}

/** نصُّ مربّع التأكيد قبل الحفظ. */
export const PENDING_DECISION_ACK_LABEL = "أعلم — هذا بيعٌ آخر غيرُ ما قرّره الطبيب، أكمله من هنا";

/** السطرُ الأصفر على بطاقة «بانتظار الحسم» — و«إلغاء الحسم» للمسؤول ومدير الفرع وحدهما (`canCancelDecision`)، فمَن لا يملكه يُقال له مَن يطلبه. */
export function laterPartSaleLine(at: string, mayCancelDecision: boolean): string {
  const exit = mayCancelDecision
    ? "فاضغط «إلغاء الحسم» بسببٍ مثل «البيع سُجّل من شراء جزء»"
    : "فاطلب «إلغاء الحسم» من مدير الفرع أو المسؤول";
  return `سُجّل لهذا المريض بيعُ جزءٍ من «شراء جزء» بعد هذه المعاينة (${formatDate(at)}). `
    + `إن كان هو البيعَ نفسَه ${exit} — لا «إتمام البيع» فيتكرّر البيع، ولا «لم يشترِ».`;
}

/**
 * **الحسمُ المُلغى والعملُ على جهازٍ آخر** (§4.jz التكملة — واقعةُ سليمة): بطاقةُ جهاز المعاينة بعد «إلغاء الحسم» تقول أين ذهب
 * العمل — أمرُ التصنيع الذي فتحه البيعُ على الجهاز الآخر، وخبيرُه، ومرحلتُه — بدل «الخبير: لم يُختَر بعد».
 */
export type ElsewhereWorkOrder = {
  orderId: number; expertUserId: number; expertName: string | null; stage: string; status: string; createdAt: string;
};

export const DECISION_CANCELLED_ELSEWHERE_TITLE = "أُلغي الحسم — العمل قائمٌ على الجهاز الآخر";

export function decisionCancelledElsewhereLine(
  o: ElsewhereWorkOrder, labels: { stage: Record<string, string>; status: Record<string, string> },
): string {
  const expert = o.expertName ?? `#${o.expertUserId}`;
  const stage = labels.stage[o.stage] ?? o.stage;
  const where = o.status === "active" ? `المرحلة: ${stage}` : (labels.status[o.status] ?? o.status);
  return `أمر التصنيع #${o.orderId} عند الخبير ${expert} (${where}) — فُتح ${formatDate(o.createdAt)}`;
}
