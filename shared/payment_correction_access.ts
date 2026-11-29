// **مَن يصحّح الدفعة، وكيف** (§4.hh التكملة — ترحيل ٢٠٦) — قاعدةٌ واحدة يقرؤها الخادمُ (`PATCH`/`DELETE /api/payments/:id` و`/session-info`)
// والواجهةُ (أزرارُ سجلّ المدفوعات ونافذتاه)، فلا يظهر زرٌّ يردّه الخادم ولا يُخفى ما يفتحه.
//
//  • **المسؤولُ العام** ⟵ يطبّق مباشرةً (`direct`).
//  • **«تعديل المدفوعات»** (`canEditPayments` — مديرُ الفرع ومَن أُشعل له) ⟵ **كما كان** (`protected`): المبلغُ والتاريخُ والوسمُ والمجّانيُّ
//    طلبٌ يعتمده المسؤول، والملاحظةُ وعددُ الجلسات مباشران. (لم يُطلب تغييرُ المدراء.)
//  • **«طلب تصحيح المدفوعات (بموافقة المسؤول)»** (`canRequestPaymentCorrection`) بلا «تعديل المدفوعات» ⟵ **كلُّ ما يغيّره طلبٌ** (`request_all`):
//    المبلغُ والتاريخُ والوسمُ والمجّانيُّ والملاحظةُ وعددُ الجلسات — ولا يُطبَّق شيءٌ قبل اعتماد المسؤول (طلبُ المالك ٢٠٢٦-١١-٢٩).
//    **ولا يعمل بلا «عرض المدفوعات»** (تحقّقُ الفرع ٢٠٢٦-١١-٢٩): مَن لا يرى الدفعاتِ لا يطلب تصحيحَها — كان يقرأ مبلغَ أيّ دفعةٍ في فرعه
//    وملاحظتَها برقمها من ردّ الطلب (`beforeSnapshot`) ويطلب حذفَ ما لا يراه. والخادمُ والواجهةُ يقرآن الدالّةَ نفسَها.
//  • والحذفُ: المسؤولُ مباشرةً، و«حذف المدفوعات» أو المفتاحُ الجديد ⟵ طلب.

import { toEnglishDigits } from "./digits";

export type PaymentEditMode = "direct" | "protected" | "request_all";
export type PaymentDeleteMode = "direct" | "request";

type SessionLike = {
  isAdmin?: unknown;
  permissions?: {
    canViewPayments?: unknown;
    canEditPayments?: unknown;
    canDeletePayments?: unknown;
    canRequestPaymentCorrection?: unknown;
  } | null;
} | null | undefined;

/** حاملُ «طلب تصحيح المدفوعات» **ومعه «عرض المدفوعات»** — والمسؤولُ لا يطلب ولو حمله (يصحّح مباشرةً). */
export function canRequestPaymentCorrection(s: SessionLike): boolean {
  return s?.isAdmin !== true && s?.permissions?.canRequestPaymentCorrection === true && s?.permissions?.canViewPayments === true;
}

/** كيف يعدّل هذا الحسابُ الدفعة — أو `null` لا يعدّلها. */
export function paymentEditMode(s: SessionLike): PaymentEditMode | null {
  if (s?.isAdmin === true) return "direct";
  if (s?.permissions?.canEditPayments === true) return "protected";
  if (canRequestPaymentCorrection(s)) return "request_all";
  return null;
}

/** كيف يحذف هذا الحسابُ الدفعة — أو `null` لا يحذفها. */
export function paymentDeleteMode(s: SessionLike): PaymentDeleteMode | null {
  if (s?.isAdmin === true) return "direct";
  if (s?.permissions?.canDeletePayments === true || canRequestPaymentCorrection(s)) return "request";
  return null;
}

// ══ ما تغيّر — مقروءاً، للمسؤول في «طلبات التصحيح» وفي تلغرام، وللطالب في «طلباتي» ═════════════════════════

export const PAYMENT_CORRECTION_FIELD_LABELS: Record<string, string> = {
  amount: "المبلغ",
  date: "التاريخ المالي",
  paymentTreatmentType: "نوع العلاج",
  isFreeSessions: "جلسات مجانية",
  notes: "الملاحظات",
  sessionCount: "عدد الجلسات",
};

/** ترتيبُ الحقول في العرض ثابتٌ ومقروء — لا ترتيبَ مفاتيح JSON. */
export const PAYMENT_CORRECTION_FIELD_ORDER = ["amount", "date", "paymentTreatmentType", "isFreeSessions", "notes", "sessionCount"] as const;

const latin = (s: string) => toEnglishDigits(s);

/** يومُ بغداد `YYYY-MM-DD` من لحظةٍ مخزَّنة — بأرقامٍ إنكليزية (§4.hg). */
function baghdadYmd(v: unknown): string {
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) return latin(String(v));
  return new Date(d.getTime() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** قيمةُ الحقل نصّاً — المبلغُ بفواصله الإنكليزية و«د.ع»، والتاريخُ يومُ بغداد، والعَلَمُ نعم/لا، والفراغُ «—». */
export function paymentCorrectionValueText(field: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  switch (field) {
    case "amount": {
      const n = Number(latin(String(value)));
      return Number.isFinite(n) ? `${n.toLocaleString("en-US")} د.ع` : latin(String(value));
    }
    case "date": return baghdadYmd(value);
    case "isFreeSessions": return value === true || value === "true" ? "نعم" : "لا";
    default: return latin(String(value));
  }
}

/** الحقولُ المطلوب تغييرُها بترتيبها — ما في `requestedPatch` وحده. */
export function paymentCorrectionPatchKeys(patch: Record<string, unknown> | null | undefined): string[] {
  if (!patch) return [];
  return PAYMENT_CORRECTION_FIELD_ORDER.filter((k) => Object.prototype.hasOwnProperty.call(patch, k));
}

/**
 * **سطورُ «قبل ← بعد»** لطلبٍ واحد: لكلّ حقلٍ تغيّر سطرٌ بقيمته قبل الطلب (اللقطة) وبعده (المطلوب)؛ وللحذف سطرٌ يقول ما يُحذف
 * (المبلغ واليوم والوسم). والسهمُ «←» كبقيّة رسائل الطلبات (§4.ce): القديمُ يميناً والجديدُ يساراً في السطر العربيّ.
 */
export function paymentCorrectionChangeLines(
  action: string,
  before: Record<string, unknown> | null | undefined,
  patch: Record<string, unknown> | null | undefined,
): string[] {
  const b = before ?? {};
  if (action === "delete") {
    const parts = [
      `${PAYMENT_CORRECTION_FIELD_LABELS.amount} ${paymentCorrectionValueText("amount", b.amount)}`,
      `بتاريخ ${paymentCorrectionValueText("date", b.date)}`,
      b.paymentTreatmentType ? `${PAYMENT_CORRECTION_FIELD_LABELS.paymentTreatmentType} ${paymentCorrectionValueText("paymentTreatmentType", b.paymentTreatmentType)}` : "",
    ].filter(Boolean);
    return [`حذفُ الدفعة: ${parts.join(" · ")}`];
  }
  return paymentCorrectionPatchKeys(patch).map((k) =>
    `${PAYMENT_CORRECTION_FIELD_LABELS[k] ?? k}: ${paymentCorrectionValueText(k, b[k])} ← ${paymentCorrectionValueText(k, (patch as any)[k])}`);
}
