// **أوامرُ المسؤول لمدير الفرع — باعتماد المسؤول** (§4.jh — طلبُ المالك ٢٠٢٦-١٢-٠٧: «كلُّ أمرٍ نعمله مستقبلاً اجعل مدراءَ الفروع أيضاً
// يتمكّنون من عمله بشرط وصول اعتمادٍ لي كمسؤول»).
//
// ══ القاعدةُ الدائمة ═══════════════════════════════════════════════════════════════════════════════════════════════════
//  • **المسؤولُ العام** ⟵ يطبّق مباشرةً (`direct`).
//  • **مديرُ الفرع** ⟵ يملأ النافذةَ نفسَها ويُحفظ **طلباً** (`request`) في طابور «طلبات التصحيح» (`financial_correction_requests`)
//    بنوع هدفٍ لكلّ أمر، ولا يتغيّر شيءٌ قبل اعتماد المسؤول. والاعتمادُ ينادي **الكاتبَ نفسَه** الذي يكتب به المسؤولُ مباشرةً
//    (بلقطةٍ تُقارَن تحت القفل — تغيّرَ شيءٌ بعد الطلب ⟵ ٤٠٩ ولا يُكتب حرف)، فلا نسخةٌ ثانية من المنطق.
//  • **وأيُّ أمرٍ إداريّ جديد يُفتح لمدير الفرع يُبنى هكذا**: نوعُ هدفٍ في `MANAGER_APPROVAL_TARGETS` (وقيدُ الترحيل)، وفرعُ طلبٍ في نقطته
//    بـ`managerActionMode`، وفرعُ اعتمادٍ في `server/manager_approvals/store.ts` يستدعي الكاتبَ الواحد بخطّافٍ في معاملته.
//  • **وتخفيفُ المالك ٢٠٢٦-١٢-١٨ (§4.jy)**: الطلبُ الماليّ الذي لا يقرّره المسؤولُ خلال المهلة (٣٠ دقيقة افتراضاً) يتحوّل إلى مدير فرعه
//    فيقرّره بالتفويض — لا طلبَه هو. فالقاعدةُ أعلاه باقية (المديرُ يطلب)، والتحويلُ بابٌ ثانٍ للقرار لا للتنفيذ المباشر.
//
// والأوامرُ اليوم: «تصحيح / إلغاء العملية» (`operation_reversal`) و«تصحيح سعر البيع» (`sale_price`)؛ وتكلفةُ القسم (`case_cost`) بقاعدتها
// في `payment_correction_access.ts` (`caseCostEditMode`).

import { hasRole } from "./user_roles";

export type ManagerActionMode = "direct" | "request";

type SessionLike = { isAdmin?: unknown; role?: unknown; roles?: unknown; extraRoles?: unknown } | null | undefined;

/** المسؤولُ مباشرةً، ومديرُ الفرع طلباً، ولا ثالث. */
export function managerActionMode(s: SessionLike): ManagerActionMode | null {
  if (s?.isAdmin === true) return "direct";
  if (hasRole(s as any, "branch_manager")) return "request";
  return null;
}

/** أنواعُ الهدف التي تُطلب بهذه القاعدة (بجانب `payment` و`case_cost` في الطابور نفسِه). */
export const MANAGER_APPROVAL_TARGETS = ["sale_price", "operation_reversal"] as const;
export type ManagerApprovalTarget = (typeof MANAGER_APPROVAL_TARGETS)[number];
export const isManagerApprovalTarget = (t: unknown): t is ManagerApprovalTarget =>
  typeof t === "string" && (MANAGER_APPROVAL_TARGETS as readonly string[]).includes(t);

export const MANAGER_APPROVAL_TITLES: Record<ManagerApprovalTarget, string> = {
  sale_price: "طلبُ تصحيح سعر البيع",
  operation_reversal: "طلبُ تصحيح / إلغاء العملية",
};

/** ما يُقال لمدير الفرع بعد الحفظ. */
export const MANAGER_REQUEST_SENT_TEXT = "أُرسل الطلب إلى المسؤول — لا يتغيّر شيءٌ قبل اعتماده، وتجده في «طلباتي لتصحيح الدفعات».";

const money = (n: unknown) => `${(Number(n) || 0).toLocaleString("en-US")} د.ع`;

/**
 * **سطورُ ما يُطلب** — مقروءةً للمسؤول في الصفحة وتلغرام، وللطالب في «طلباتي». من لقطة الطلب (`before`) والمطلوب (`patch`).
 */
export function managerApprovalLines(
  target: ManagerApprovalTarget,
  before: Record<string, unknown> | null | undefined,
  patch: Record<string, unknown> | null | undefined,
): string[] {
  const b = before ?? {};
  const p = patch ?? {};
  if (target === "sale_price") {
    const lines = [
      `${b.itemLabel ? `الجهاز: ${b.itemLabel}` : "سعر البيع"}`,
      `سعر البيع: ${money(b.approvedPrice)} ← ${money(p.finalPrice)}`,
      `السعر الأصلي ${money(p.originalPrice)} · الخصم ${money(p.discountAmount)}`,
    ];
    if (Number(p.absorbCaseCostEdit) > 0) lines.push(`ويُطوى تعديلُ كلفةٍ سابق بمبلغ ${money(p.absorbCaseCostEdit)}`);
    return lines;
  }
  const lines: string[] = [];
  lines.push(`${String(b.actionLabel ?? "تصحيح العملية")}${b.itemLabel ? ` — ${b.itemLabel}` : ""}`);
  if (b.statusText) lines.push(`حالتها الآن: ${b.statusText}`);
  for (const s of Array.isArray(b.summary) ? b.summary : []) {
    const t = typeof s === "string" ? s : (s as any)?.text;
    if (t) lines.push(String(t));
  }
  if (p.replacementLabel) lines.push(`البديل: ${p.replacementLabel}`);
  return lines;
}
