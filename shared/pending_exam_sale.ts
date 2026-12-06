/**
 * **لا بيعَ لمريضٍ ينتظر معاينةَ الطبيب** (طلبُ المالك ٢٠٢٦-١٢-٠٦، §4.jc).
 *
 * الواقعة: مريضٌ أُرسل إلى المعاينة، فبِيع له سليكونٌ من «شراء جزء» قبل أن تكتمل، ثمّ بِيع له مرّةً ثانية من
 * «إتمام البيع» بعدها — فتكرّر البيع. فالقاعدة: ما دام المريضُ في «معايناتي» لقسم أجهزة (أطراف صناعية أو مساند)
 * لا يمرّ أيُّ بابِ بيع له — بيعُ الجزء والصيانةُ و«إتمام البيع» وتأكيدُ الشراء الموروث — حتى تُوقَّع المعاينة
 * أو يُلغى طلبُها. **والعلاجُ الطبيعيّ خارجها** (قرارُ المالك في البند ١٧: الدفعُ لا ينتظر معاينتَه — §4.bi).
 *
 * والتعريفُ «في معايناتي» هو قائمةُ عمل الطبيب نفسُها (`getWorklist` بمريضٍ واحد) لا نسخةٌ ثانية.
 */

/** أقسامُ الأجهزة التي يحجب انتظارُ معاينتها البيع. */
export const SALE_BLOCKING_EXAM_SPECIALTIES = ["prosthetic", "medical_support"] as const;

export const PENDING_EXAM_SALE_CODE = "sale_blocked_pending_exam";

export type PendingExamItem = {
  caseType: string;
  /** عنوانُ ما طُلب بالعربية («سليكون» · «طرف صناعي كامل») أو `null` لطلبٍ بلا جهاز. */
  itemLabel: string | null;
  /** منذ متى ينتظر — ISO أو `null`. */
  waitingSince: string | null;
};

const DEPT_LABELS: Record<string, string> = {
  prosthetic: "الأطراف الصناعية",
  medical_support: "المساند الطبية",
};

export function pendingExamLine(it: PendingExamItem): string {
  const dept = DEPT_LABELS[it.caseType] ?? "قسم الأجهزة";
  return it.itemLabel ? `${dept}: ${it.itemLabel}` : dept;
}

/** الرسالةُ الواحدة للخادم والواجهة — تقول السببَ وما يُفعل. */
export function pendingExamSaleMessage(items: PendingExamItem[]): string {
  const what = items.length > 0 ? ` (${items.map(pendingExamLine).join(" · ")})` : "";
  return "لا بيعَ لهذا المريض الآن — أُرسل إلى معاينة الطبيب ولم تكتمل بعد"
    + what
    + ". انتظر توقيعَ المعاينة ثمّ أتمّ البيع من قرارها، أو ألغِ طلبَ المعاينة إن أُرسل خطأً.";
}
